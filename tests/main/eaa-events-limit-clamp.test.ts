// =============================================================
// batch 100 — eaa range/search handler 的 limit 钳制与参数构造漂移
// buildRangeArgs(batch37)已钳 Math.max(1,floor),但 handler 的
// effectiveLimit 仍 Math.min(1000,floor): limit=0.5 → CLI 收 --limit 1
// 而 effectiveLimit=0 → events.length>=0 恒真,空结果也标 truncated
// (前端误提示缩小日期范围)。search 侧同款: 0<limit<1 直发 --limit 0。
// 契约: 两处与 buildRangeArgs 同口径 floor 钳 [1,1000]。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/eaa-events-limit-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerEventHandlers } = await import('../../src/main/ipc/eaa/handlers-events')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')

const event = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  registerEventHandlers({ invalidateStudentsCache: vi.fn() } as never)
})

describe('eaa:range — truncated 判定与 CLI limit 同口径', () => {
  it('limit=0.5 空结果不标 truncated(缺陷形态: effectiveLimit=0 恒真)', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: { events: [] } })
    const r = (await invokeRegisteredHandler('eaa:range', event, [
      '2026-11-01',
      '2026-11-18',
      0.5,
    ])) as { success: boolean; data: { truncated?: boolean } }
    expect(r.success).toBe(true)
    expect(r.data.truncated).toBeFalsy()
    // CLI 参数与判定同口径: --limit 1
    expect(mocks.execute.mock.calls[0][0].args).toContain('1')
  })

  it('limit=0.5 返回 1 条时标 truncated(钳后口径回归锚)', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: { events: [{ id: 'e1' }] } })
    const r = (await invokeRegisteredHandler('eaa:range', event, [
      '2026-11-01',
      '2026-11-18',
      0.5,
    ])) as { success: boolean; data: { truncated?: boolean } }
    expect(r.data.truncated).toBe(true)
  })

  it('正常 limit 行为不变(回归锚)', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: { events: [{ id: 'e1' }] } })
    const r = (await invokeRegisteredHandler('eaa:range', event, [
      '2026-11-01',
      '2026-11-18',
      50,
    ])) as { success: boolean; data: { truncated?: boolean } }
    expect(r.data.truncated).toBeFalsy()
  })
})

describe('eaa:search — limit 下界钳制', () => {
  it('limit=0.5 不得发 --limit 0(缺陷形态: floor→0 直发)', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: { events: [], students: [] } })
    await invokeRegisteredHandler('eaa:search', event, ['张三', 0.5])
    const args = mocks.execute.mock.calls[0][0].args as string[]
    const i = args.indexOf('--limit')
    expect(i).toBeGreaterThanOrEqual(0)
    expect(args[i + 1]).toBe('1')
  })

  it('正常 limit 透传(回归锚)', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: { events: [], students: [] } })
    await invokeRegisteredHandler('eaa:search', event, ['张三', 20])
    const args = mocks.execute.mock.calls[0][0].args as string[]
    expect(args[args.indexOf('--limit') + 1]).toBe('20')
  })
})
