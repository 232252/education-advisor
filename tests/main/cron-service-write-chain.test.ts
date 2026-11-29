// =============================================================
// batch 228 — cron 服务的写盘串成一条链:在途写盘有人等
//
// 缺陷形态:用户任务 / 调度覆盖的落盘是 500ms 节流,到点后 `void` 出去,谁也不跟。
//   ① shutdown() 只清还没到点的定时器、只等自己那一次 flush —— 比 flush 早开写、
//      晚落盘的那一笔没人等:shutdown 返回之后它照样落地(全量跑结尾偶发一行
//      「补删 ← cron-service-expressions」:测试收尾删了目录,在途写盘撞 ENOENT 后
//      重建父目录重试,把目录建回来);
//   ② 备份恢复的「暂停写盘」闸门只拦还没到点的定时器,已经开写的那一笔仍会落地 ——
//      晚于替换落盘时,把恢复进来的任务文件盖回旧内存(batch96 / batch160 同型窗口,
//      这回卡在「在途」上;见 cron-reload-after-restore)。
// 修法:所有写盘排在同一条链上(persistUserTasksNow 自己也排队),shutdown 的最后一笔
// 排在在途写入之后;settleWrites() 给「要动文件的人」等在途写盘。
//
// 这里用一道可控的闸门把 atomicWrite 卡在「已开写、没落盘」,让在途状态可以稳定复现。
// =============================================================

import { existsSync } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred } from './helpers/deferred'

/** 闸门状态与每笔写盘的轨迹(vi.mock 工厂里也要用,所以 hoisted) */
const gate = vi.hoisted(() => ({
  /** 卡住下一笔写盘:entered 之后、release 之前不真正写(一次性) */
  hold: null as null | { entered: () => void; release: Promise<void> },
  /** 每笔 atomicWrite 的 start / end,按发生顺序 */
  events: [] as Array<{ phase: 'start' | 'end'; file: string }>,
}))

vi.mock('electron', async () => (await import('./helpers/electron-mock')).electronMock())
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ feishu: { bitableSync: { enabled: false, syncInterval: '0 */6 * * *' } } }),
  },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn().mockReturnValue('') },
}))
vi.mock('../../src/main/services/feishu-service', () => ({
  syncBitableNow: vi.fn().mockResolvedValue({ success: true }),
}))
vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  const { basename } = await import('node:path')
  return {
    ...actual,
    async atomicWrite(
      filePath: string,
      data: string | Buffer,
      encoding?: BufferEncoding,
    ): Promise<void> {
      gate.events.push({ phase: 'start', file: basename(filePath) })
      const hold = gate.hold
      if (hold) {
        gate.hold = null
        hold.entered()
        await hold.release
      }
      try {
        await actual.atomicWrite(filePath, data, encoding)
      } finally {
        gate.events.push({ phase: 'end', file: basename(filePath) })
      }
    },
  }
})

const { app } = await import('electron')
const { cronService } = await import('../../src/main/services/cron-service')

const TASKS_FILE = 'cron.user.json'

/** 某个文件至今的写盘轨迹,如 ['start', 'end', 'start'] */
function trace(file: string): string[] {
  return gate.events.filter((e) => e.file === file).map((e) => e.phase)
}

/** 轮询到条件成立为止(真实时间上限;不用 setTimeout —— 它被用例接管了) */
async function waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const start = performance.now()
  while (!condition()) {
    if (performance.now() - start > timeoutMs) return false
    await new Promise((resolve) => setImmediate(resolve))
  }
  return true
}

const userTask = (name: string) => ({
  name,
  agentId: 'main',
  expression: '0 9 * * *',
  prompt: 'p',
  enabled: true,
  modelTier: 'low_cost' as const,
})

/** 让下一笔节流写盘停在「已开写、没落盘」:返回放行函数 */
let pendingRelease: (() => void) | null = null
async function holdNextDebouncedWrite(): Promise<() => void> {
  const entered = deferred()
  const release = deferred()
  gate.hold = { entered: () => entered.resolve(), release: release.promise }
  cronService.addTask(userTask('在途任务'))
  await vi.advanceTimersByTimeAsync(600) // 节流到点:开写,卡在闸门口
  await entered.promise
  const letGo = () => {
    pendingRelease = null
    release.resolve()
  }
  pendingRelease = letGo
  return letGo
}

beforeEach(() => {
  // 只接管 setTimeout / clearTimeout:节流定时器由用例推进,fs 照常异步
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  gate.events.length = 0
  gate.hold = null
})
afterEach(() => {
  // 用例半路断了也要放行:卡着的写盘会把写盘链后面的(含 afterAll 的 shutdown)一起拖住
  pendingRelease?.()
  vi.useRealTimers()
})
afterAll(async () => {
  await cronService.shutdown()
})

describe('cronService 写盘串行链 — 在途写盘有人等', () => {
  it('shutdown 等在途的节流写盘落定;最后一笔 flush 排在它后面', async () => {
    const release = await holdNextDebouncedWrite()

    let shutdownDone = false
    const shutdown = cronService.shutdown().then(() => {
      shutdownDone = true
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(shutdownDone, '在途写盘还没落盘,shutdown 不该返回').toBe(false)
    expect(trace(TASKS_FILE), '最后一笔 flush 不该与在途写盘并发').toEqual(['start'])

    release()
    await shutdown
    expect(trace(TASKS_FILE), '在途那笔先落盘,最后一笔 flush 再写').toEqual([
      'start',
      'end',
      'start',
      'end',
    ])
  })

  it('shutdown 返回之后不再有晚到的写盘:目录删掉后不会被建回来', async () => {
    const release = await holdNextDebouncedWrite()

    let shutdownDone = false
    const shutdown = cronService.shutdown().then(() => {
      shutdownDone = true
    })
    // 在途写盘一直卡着:shutdown 不该自己返回(半秒内返回了,就是没等在途写盘)
    await waitFor(() => shutdownDone, 500)
    expect(shutdownDone, '在途写盘还卡着,shutdown 已经返回了').toBe(false)

    release()
    await shutdown
    const userData = app.getPath('userData')
    await fsp.rm(userData, { recursive: true, force: true })
    // 留足时间让任何「晚到的写盘」现身
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
    expect(
      existsSync(path.join(userData, TASKS_FILE)),
      'shutdown 返回之后还有写盘把文件(和目录)写了回来',
    ).toBe(false)
  })

  it('persistUserTasksNow 排在在途写盘之后,同一文件的两笔写不并发', async () => {
    const release = await holdNextDebouncedWrite()

    const now = cronService.persistUserTasksNow()
    await vi.advanceTimersByTimeAsync(100)
    expect(trace(TASKS_FILE), '在途写盘没落盘,第二笔不该开写').toEqual(['start'])

    release()
    await now
    expect(trace(TASKS_FILE)).toEqual(['start', 'end', 'start', 'end'])
  })

  it('settleWrites:没有在途写盘立即返回;有在途写盘等它落盘', async () => {
    const cron = cronService as unknown as { settleWrites?: () => Promise<void> }
    expect(typeof cron.settleWrites).toBe('function')
    if (typeof cron.settleWrites !== 'function') return
    await cronService.settleWrites()

    const release = await holdNextDebouncedWrite()
    let settled = false
    const settle = cronService.settleWrites().then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(settled, '在途写盘还卡着,settleWrites 不该返回').toBe(false)

    release()
    await settle
    expect(settled).toBe(true)
    expect(trace(TASKS_FILE)).toEqual(['start', 'end'])
  })
})
