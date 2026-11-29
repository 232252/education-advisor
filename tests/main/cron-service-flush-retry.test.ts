// =============================================================
// Cron Service — flushLogs 失败时日志恢复回归测试
// 修复: 写入失败时日志恢复到 buffer 前部,避免数据丢失
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(
  fileTmpDir(),
  `cron-flush-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
const userDataDir = path.join(tmpRoot, 'userData')

const mocks = vi.hoisted(() => ({
  userDataDirHolder: { value: '' },
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return mocks.userDataDirHolder.value
    throw new Error(`Unexpected path: ${name}`)
  }),
  isPackaged: false,
}))

vi.mock('electron', () => ({
  app: {
    getPath: mocks.getPath,
    isPackaged: mocks.isPackaged,
  },
  BrowserWindow: class {},
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({
      feishu: { bitableSync: { enabled: false } },
      general: { timezone: 'Asia/Shanghai' },
    }),
  },
}))

vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn().mockReturnValue('') },
}))

vi.mock('../../src/main/services/feishu-service', () => ({
  syncBitableNow: vi.fn(),
}))

// cron-service 的三个文件路径在 constructor 里按 getPath('userData') 算定:import 之前把值给上。
// 此前是静态 import(先于模块体执行)+ beforeAll 里才赋值 —— 路径一直是空串拼出来的裸文件名,
// 没写出事只是因为这个文件只测日志;batch228 加了收尾的 shutdown,就把 cron.user.json 写到了
// 仓库根。现在构造期就拿到本文件专属的 userData(服务本身也拒绝空串了,见 cron-empty-userdata)。
mocks.userDataDirHolder.value = userDataDir
const { cronService } = await import('../../src/main/services/cron-service')

// batch228: 文件级收尾先落定写盘(shutdown 会等在途的节流写盘);见 test-teardown-hygiene
afterAll(async () => {
  await cronService.shutdown()
})

interface ServiceInternals {
  logBuffer: Array<Record<string, unknown>>
  flushLogs: () => Promise<void>
}

describe('cronService flushLogs 失败时日志恢复', () => {
  beforeAll(async () => {
    await fsp.mkdir(userDataDir, { recursive: true })
  })

  afterAll(async () => {
    try {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    // 清空 buffer
    const svc = cronService as unknown as ServiceInternals
    svc.logBuffer.length = 0
  })

  it('写入失败时日志应恢复到 buffer,不丢失', async () => {
    vi.spyOn(fsp, 'appendFile').mockRejectedValue(new Error('disk full'))

    const svc = cronService as unknown as ServiceInternals
    const entry = { taskId: 'fail-test', status: 'error', timestamp: Date.now() }
    svc.logBuffer.push(entry)

    await cronService.flushLogs()

    // 日志应恢复到 buffer
    expect(svc.logBuffer.length).toBeGreaterThan(0)
    expect(svc.logBuffer[0]).toEqual(entry)
  })

  it('写入成功时 buffer 应被清空', async () => {
    vi.spyOn(fsp, 'appendFile').mockResolvedValue(undefined)

    const svc = cronService as unknown as ServiceInternals
    svc.logBuffer.push({ taskId: 'ok-test', status: 'success', timestamp: Date.now() })

    await cronService.flushLogs()

    expect(svc.logBuffer.length).toBe(0)
  })

  it('连续失败时 buffer 不超过 500 条上限', async () => {
    vi.spyOn(fsp, 'appendFile').mockRejectedValue(new Error('persistent failure'))

    const svc = cronService as unknown as ServiceInternals

    // 模拟大量日志写入失败
    for (let i = 0; i < 600; i++) {
      svc.logBuffer.push({ taskId: `overflow-${i}`, timestamp: Date.now() })
      await cronService.flushLogs()
    }

    expect(svc.logBuffer.length).toBeLessThanOrEqual(500)
  })

  it('失败后恢复写入成功应清空 buffer', async () => {
    const svc = cronService as unknown as ServiceInternals

    // 第一次失败
    vi.spyOn(fsp, 'appendFile').mockRejectedValueOnce(new Error('transient'))
    svc.logBuffer.push({ taskId: 'retry-test', status: 'error', timestamp: Date.now() })
    await cronService.flushLogs()
    expect(svc.logBuffer.length).toBeGreaterThan(0)

    // 第二次成功
    vi.spyOn(fsp, 'appendFile').mockResolvedValueOnce(undefined)
    await cronService.flushLogs()
    expect(svc.logBuffer.length).toBe(0)
  })
})
