// =============================================================
// batch 37 — eaa 工具 limit 须钳制(与 IPC buildRangeArgs 同口径)
// rangeTool/searchEventsTool 用 String(params.limit ?? default):
// NaN 非 nullish 穿过 ?? → '--limit NaN';负数 → '--limit -3' 被 clap
// 当选项报错;小数 → '--limit 2.5'。IPC 侧已钳 [1,1000] floor,工具侧漂移。
// 契约: 工具 limit 经 Math.min(1000,Math.max(1,Math.floor(limit))) 钳制,
//       非有限数回退默认值。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: bridge,
  getErrorMessage: (r: { data?: string; stderr?: string }, f: string) =>
    typeof r.data === 'string' && r.data ? r.data : r.stderr || f,
}))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/eaa-limit-clamp-test'), isPackaged: false },
}))

const { rangeTool, searchEventsTool } = await import('../../src/main/services/eaa-tools')

function limitArg(): string {
  const args: string[] = bridge.execute.mock.calls[0][0].args
  const i = args.indexOf('--limit')
  return args[i + 1]
}

beforeEach(() => {
  vi.clearAllMocks()
  bridge.execute.mockResolvedValue({ success: true, data: { events: [] }, stderr: '', exitCode: 0 })
})

describe('rangeTool — limit 钳制', () => {
  it('NaN → 回退默认 100(不得 --limit NaN)', async () => {
    await rangeTool.execute('t', { start: '2026-01-01', end: '2026-12-31', limit: NaN })
    expect(limitArg()).toBe('100')
  })

  it('负数 → 钳到 1(不得 --limit -3)', async () => {
    await rangeTool.execute('t', { start: '2026-01-01', end: '2026-12-31', limit: -3 })
    expect(limitArg()).toBe('1')
  })

  it('小数 → floor(不得 --limit 2.5)', async () => {
    await rangeTool.execute('t', { start: '2026-01-01', end: '2026-12-31', limit: 2.5 })
    expect(limitArg()).toBe('2')
  })

  it('超上限 → 钳到 1000', async () => {
    await rangeTool.execute('t', { start: '2026-01-01', end: '2026-12-31', limit: 99999 })
    expect(limitArg()).toBe('1000')
  })

  it('正常值不变(回归锚)', async () => {
    await rangeTool.execute('t', { start: '2026-01-01', end: '2026-12-31', limit: 50 })
    expect(limitArg()).toBe('50')
  })
})

describe('searchEventsTool — limit 钳制', () => {
  it('NaN → 回退默认 50(不得 --limit NaN)', async () => {
    await searchEventsTool.execute('t', { query: '张三', limit: NaN })
    expect(limitArg()).toBe('50')
  })

  it('负数 → 钳到 1', async () => {
    await searchEventsTool.execute('t', { query: '张三', limit: -3 })
    expect(limitArg()).toBe('1')
  })

  it('超上限 → 钳到 1000', async () => {
    await searchEventsTool.execute('t', { query: '张三', limit: 99999 })
    expect(limitArg()).toBe('1000')
  })

  it('正常值不变(回归锚)', async () => {
    await searchEventsTool.execute('t', { query: '张三', limit: 20 })
    expect(limitArg()).toBe('20')
  })
})