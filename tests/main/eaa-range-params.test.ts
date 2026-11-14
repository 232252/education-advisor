// =============================================================
// buildRangeArgs — limit 边界
// 0<limit<1 时 Math.floor→0 产生 '--limit 0',range handler 的
// effectiveLimit=0 使 events.length>=0 恒真,空结果也标 truncated。
// 期望: 小于 1 的正 limit 钳到 ≥1,不得出现 --limit 0。
// =============================================================

import { describe, expect, it } from 'vitest'
import { buildRangeArgs } from '../../src/main/ipc/eaa/params'

describe('buildRangeArgs — limit 边界', () => {
  it('limit=0.5 不得产生 --limit 0', () => {
    const r = buildRangeArgs('2026-01-01', '2026-01-31', 0.5)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.args).not.toContain('0')
      const i = r.args.indexOf('--limit')
      if (i >= 0) expect(Number(r.args[i + 1])).toBeGreaterThanOrEqual(1)
    }
  })

  it('limit=1 正常', () => {
    const r = buildRangeArgs('2026-01-01', '2026-01-31', 1)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.args).toEqual(['2026-01-01', '2026-01-31', '--limit', '1'])
  })

  it('limit=500 正常', () => {
    const r = buildRangeArgs('2026-01-01', '2026-01-31', 500)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.args).toContain('500')
  })

  it('limit 超 1000 封顶', () => {
    const r = buildRangeArgs('2026-01-01', '2026-01-31', 5000)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.args).toContain('1000')
  })

  it('start 晚于 end 拒绝', () => {
    const r = buildRangeArgs('2026-03-01', '2026-01-01')
    expect(r.ok).toBe(false)
  })
})