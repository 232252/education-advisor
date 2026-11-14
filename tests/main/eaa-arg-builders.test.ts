// =============================================================
// buildAddEventArgs — delta 必须是有限数
// Infinity/NaN 经 String() 变成 '--delta Infinity'/'--delta NaN'
// 直达 Rust CLI(依赖下游报错或写坏数据)。与 fullMark 同口径:
// 非有限数应在组装阶段抛错拒绝。
// =============================================================

import { describe, expect, it } from 'vitest'
import { buildAddEventArgs } from '../../src/main/services/eaa/arg-builders'

const base = { studentName: '张三', reasonCode: 'LATE' }

describe('buildAddEventArgs — delta 有限数校验', () => {
  it('delta=Infinity 必须抛错,不得组装出 --delta Infinity', () => {
    expect(() => buildAddEventArgs({ ...base, delta: Number.POSITIVE_INFINITY })).toThrow()
  })

  it('delta=NaN 必须抛错', () => {
    expect(() => buildAddEventArgs({ ...base, delta: Number.NaN })).toThrow()
  })

  it('delta=-Infinity 必须抛错', () => {
    expect(() => buildAddEventArgs({ ...base, delta: Number.NEGATIVE_INFINITY })).toThrow()
  })

  it('合法 delta 正常组装', () => {
    const args = buildAddEventArgs({ ...base, delta: -2 })
    expect(args).toContain('--delta')
    expect(args[args.indexOf('--delta') + 1]).toBe('-2')
  })

  it('delta=0 合法(不得被当成 falsy 丢弃)', () => {
    const args = buildAddEventArgs({ ...base, delta: 0 })
    expect(args).toContain('--delta')
    expect(args[args.indexOf('--delta') + 1]).toBe('0')
  })
})