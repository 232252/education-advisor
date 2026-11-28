// =============================================================
// batch 182 — eaa-bridge 关停后仍可 spawn(退出/重置窗口里产生孤儿进程)
//
// 缺陷:shutdown() 只 kill 当前在途进程(activeProcesses),不设"已关闭"状态。
// 关停之后任何 execute(退出路径上排队的页面加载、工厂重置后仍在跑的定时任务、
// 备份恢复收尾里的列表刷新)都会照常排队并 spawn 一个 eaa 子进程:
//   - 应用正在退出:子进程成为孤儿,持有数据目录 .lock,下次启动要清理 stale lock;
//   - 工厂重置/恢复:在"已关停"之后又写数据,与随后的 relaunch 竞争。
//
// 契约:shutdown 后 execute / initialize 明确拒绝(文案说明需重启),不再 spawn。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  tryResolveBinaryPath: vi.fn(() => '/usr/bin/eaa'),
  shutdownActiveProcesses: vi.fn(),
  executeProcess: vi.fn(async () => ({
    // executeProcess 直接返回 EAAResult(进程执行器内部已映射)
    success: true,
    data: { ok: true },
    stderr: '',
    exitCode: 0,
  })),
}))

vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TEMP || '/tmp'}/eaa-bridge-shutdown-test`, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/eaa/binary-discovery', () => ({
  tryResolveBinaryPath: mocks.tryResolveBinaryPath,
  shutdownActiveProcesses: mocks.shutdownActiveProcesses,
  ReadCache: class {
    static key() {
      return 'k'
    }
    get() {
      return null
    }
    set() {}
    clear() {}
  },
}))
vi.mock('../../src/main/services/eaa/process-executor', () => ({
  executeProcess: mocks.executeProcess,
}))
vi.mock('../../src/main/services/eaa/platform', () => ({
  resolveBinaryPath: () => '/usr/bin/eaa',
}))
vi.mock('../../src/main/services/eaa/legacy-migration', () => ({
  ensureDataDirStructure: vi.fn(),
  cleanupStaleLock: vi.fn(),
  resolveDataDir: () => '/tmp/eaa-data',
}))
vi.mock('../../src/main/services/eaa/initialization', () => ({
  resolveReasonCodesSource: () => '/tmp/reason-codes.json',
  seedReasonCodes: vi.fn(),
  runDoctorCheck: vi.fn(async () => ({ healthy: true, message: 'ok' })),
}))
vi.mock('../../src/main/services/eaa/export-formats', () => ({
  probeExportFormats: vi.fn(async () => []),
}))

const { EAABridge } = await import('../../src/main/services/eaa-bridge')

describe('EAABridge — shutdown 后的调用闸门', () => {
  it('shutdown 后 execute:明确拒绝且不再 spawn', async () => {
    const bridge = new EAABridge()
    // 关停前正常工作(建立"可用"基线)
    const before = await bridge.execute({ command: 'info', args: [] })
    expect(before.success).toBe(true)
    expect(mocks.executeProcess).toHaveBeenCalledTimes(1)

    bridge.shutdown()

    const after = await bridge.execute({ command: 'list-students', args: [] })
    expect(after.success).toBe(false)
    expect(after.stderr).toContain('已关闭')
    // 关键:关停后不得再 spawn(修复前会继续调用 executeProcess → 孤儿进程)
    expect(mocks.executeProcess).toHaveBeenCalledTimes(1)
  })

  it('shutdown 后 initialize:明确拒绝(不再做 doctor 预热/目录写入)', async () => {
    const bridge = new EAABridge()
    bridge.shutdown()
    const result = await bridge.initialize()
    expect(result.healthy).toBe(false)
    expect(result.message).toContain('已关闭')
  })

  it('新增实例不受影响(状态在实例内,不是模块级全局)', async () => {
    const first = new EAABridge()
    first.shutdown()
    const second = new EAABridge()
    const result = await second.execute({ command: 'info', args: [] })
    expect(result.success).toBe(true)
  })
})
