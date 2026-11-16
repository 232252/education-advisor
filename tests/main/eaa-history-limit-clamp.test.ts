// =============================================================
// batch 69 — eaa_history limit 未走 clampToolLimit
// params.limit>0 即直用:limit=0.5 → slice(-0.5) 起点=len 返回空
// 时间线却标"最近0.5/N条",模型误判无记录;limit=Infinity → 全量
// 返回绕过 H4 上下文截断守卫。契约: 与 eaa_search 同口径钳制
// (NaN/负数/小数/超上限归一,floor 钳 [1,1000])。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: bridge,
  getErrorMessage: (r: { success: boolean; error?: string; stderr?: string }, f: string) =>
    !r?.success ? r?.error || r?.stderr || f : f,
}))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/eaa-history-limit-test'), isPackaged: false },
}))

const { historyTool } = await import('../../src/main/services/eaa-tools')

function events(n: number): Array<{ id: string }> {
  return Array.from({ length: n }, (_, i) => ({ id: `e${i}` }))
}

beforeEach(() => {
  bridge.execute.mockReset()
  bridge.execute.mockResolvedValue({
    success: true,
    data: { events: events(60), events_count: 60 },
    stderr: '',
    exitCode: 0,
  })
})

async function run(limit?: number): Promise<{ events: unknown[]; truncated?: string }> {
  const r = (await historyTool.execute('tc', { name: '张三', limit })) as {
    content: Array<{ text: string }>
  }
  return JSON.parse(r.content[0].text) as { events: unknown[]; truncated?: string }
}

describe('eaa_history — limit 钳制', () => {
  it('limit=0.5 不返回空时间线(floor 钳到 1)', async () => {
    const data = await run(0.5)
    // 缺陷形态: slice(-0.5) 起点=len → 空数组
    expect(data.events.length).toBe(1)
  })

  it('limit=2.5 向下取整为 2', async () => {
    const data = await run(2.5)
    expect(data.events.length).toBe(2)
  })

  it('limit=Infinity 回退默认 50(不全量返回)', async () => {
    const data = await run(Number.POSITIVE_INFINITY)
    expect(data.events.length).toBe(50)
  })

  it('limit=NaN 回退默认 50', async () => {
    const data = await run(Number.NaN)
    expect(data.events.length).toBe(50)
  })

  it('limit=5000 钳到上限 1000', async () => {
    bridge.execute.mockResolvedValue({
      success: true,
      data: { events: events(1500), events_count: 1500 },
      stderr: '',
      exitCode: 0,
    })
    const data = await run(5000)
    expect(data.events.length).toBe(1000)
  })

  it('合法 limit=10 正常截取(不回归)', async () => {
    const data = await run(10)
    expect(data.events.length).toBe(10)
  })
})