// =============================================================
// batch 231 — AgentScheduler 的覆盖写盘串成一条链(与 batch228 的 cron 写盘链同一类)
//
// 缺陷形态:persistUserOverrides 由 agent-service 在 updateAgent / toggleAgent 之后 `void` 出去,
// 谁也不持有它的 promise —— 连点两下启停是两笔并发写同一个 agents.user.yaml(谁后 rename 不定);
// AgentService.shutdown() 不等它:退出时最后一笔可能没落盘,教师下次打开发现刚才的开关没保存;
// 测试收尾删了目录之后它才落地,把目录建回来。
// 修法:每一笔排在上一笔之后;settleWrites() 给关停 / 要动文件的人等。链子永不 reject
// (写盘失败由这里记日志),前一笔失败不拖死后面的写。
//
// 用一道可控闸门把 atomicWrite 卡在「已开写、没落盘」,在途状态稳定复现。
// =============================================================

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred } from './helpers/deferred'
import { fileTmpDir } from './helpers/temp-dir'

const gate = vi.hoisted(() => ({
  /** 卡住下一笔写盘:entered 之后、release 之前不真正写(一次性) */
  hold: null as null | { entered: () => void; release: Promise<void> },
  /** 让下一笔写盘直接失败(一次性) */
  failNext: false,
  /** 每笔 atomicWrite 的轨迹,按发生顺序 */
  events: [] as string[],
}))

vi.mock('../../src/main/services/cron-service', () => ({
  cronService: {
    syncAgentSchedules: vi.fn(() => new Map()),
    getNextRunAt: vi.fn(() => undefined),
  },
}))
vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...actual,
    async atomicWrite(
      filePath: string,
      data: string | Buffer,
      encoding?: BufferEncoding,
    ): Promise<void> {
      gate.events.push('start')
      if (gate.failNext) {
        gate.failNext = false
        gate.events.push('fail')
        throw new Error('disk full (test)')
      }
      const hold = gate.hold
      if (hold) {
        gate.hold = null
        hold.entered()
        await hold.release
      }
      try {
        await actual.atomicWrite(filePath, data, encoding)
      } finally {
        gate.events.push('end')
      }
    },
  }
})

const { AgentScheduler } = await import('../../src/main/services/agent-scheduler')

const yamlPath = path.join(fileTmpDir(), 'agents.user.yaml')
/** 用例半路断了也要放行:卡着的写盘会把链子后面的写一起拖住 */
let pendingRelease: (() => void) | null = null

beforeEach(() => {
  gate.events.length = 0
  gate.hold = null
  gate.failNext = false
})
afterEach(() => {
  pendingRelease?.()
  pendingRelease = null
})

/** 新的调度器 + 两条覆盖;让下一笔写盘停在「已开写、没落盘」,返回这笔写的 promise 与放行函数 */
async function schedulerWithHeldWrite(): Promise<{
  s: InstanceType<typeof AgentScheduler>
  first: Promise<void>
  release: () => void
}> {
  const s = new AgentScheduler(yamlPath)
  s.setOverride('a', { enabled: false })
  s.setOverride('b', { enabled: false })
  const entered = deferred()
  const release = deferred()
  gate.hold = { entered: () => entered.resolve(), release: release.promise }
  const first = s.persistUserOverrides()
  await entered.promise // 节流不节流都一样:第一笔已经开写、卡在闸门口
  const letGo = () => {
    pendingRelease = null
    release.resolve()
  }
  pendingRelease = letGo
  return { s, first, release: letGo }
}

describe('AgentScheduler 覆盖写盘串行链', () => {
  it('连点两下:第二笔排在第一笔之后,同一个文件的两笔写不并发', async () => {
    const { s, first, release } = await schedulerWithHeldWrite()
    const second = s.persistUserOverrides()
    await new Promise((resolve) => setImmediate(resolve))
    expect(gate.events, '第一笔还没落盘,第二笔不该开写').toEqual(['start'])

    release()
    await Promise.all([first, second])
    await new Promise((resolve) => setImmediate(resolve))
    expect(gate.events).toEqual(['start', 'end', 'start', 'end'])
    const saved = readFileSync(yamlPath, 'utf-8')
    expect(saved).toContain('id: a')
    expect(saved).toContain('id: b')
  })

  it('settleWrites:没有在途写盘立即返回;有在途写盘等它落盘', async () => {
    const quiet = new AgentScheduler(yamlPath)
    const settleWrites = (quiet as unknown as { settleWrites?: () => Promise<void> }).settleWrites
    expect(typeof settleWrites).toBe('function')
    if (typeof settleWrites !== 'function') return
    await quiet.settleWrites()
    expect(gate.events).toEqual([])

    const { s, release } = await schedulerWithHeldWrite()
    let settled = false
    const settling = s.settleWrites().then(() => {
      settled = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled, '在途写盘还卡着,settleWrites 不该返回').toBe(false)

    release()
    await settling
    expect(settled).toBe(true)
    expect(gate.events).toEqual(['start', 'end'])
  })

  it('写盘失败不拖死链子:persistUserOverrides 不 reject,下一笔照样写', async () => {
    const s = new AgentScheduler(yamlPath)
    s.setOverride('a', { enabled: false })
    gate.failNext = true
    await expect(s.persistUserOverrides()).resolves.toBeUndefined()
    expect(gate.events).toEqual(['start', 'fail'])

    await s.persistUserOverrides()
    expect(gate.events).toEqual(['start', 'fail', 'start', 'end'])
    expect(readFileSync(yamlPath, 'utf-8')).toContain('id: a')
  })
})
