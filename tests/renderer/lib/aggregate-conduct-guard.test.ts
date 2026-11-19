// batch 141 — aggregateConductDelta 容器/元素守卫缺失
// events={} 时 !events/length===0 均不拦,.filter TypeError;events=[null]
// 时 e.name TypeError。数据源 useConductEvents 直接缓存 res.data.events
// (EAA CLI JSON 损坏形状现实存在),异常发生在 useMemo 渲染期 → 对比页崩。

import { describe, expect, it } from 'vitest'
import { aggregateConductDelta } from '../../../src/renderer/lib/academics/comparison'
import type { EAAEventRecord } from '../../../src/shared/types'

function makeEvent(overrides: Partial<EAAEventRecord> = {}): EAAEventRecord {
  return {
    event_id: 'e1',
    name: '张三',
    entity_id: 'ent1',
    timestamp: '2026-11-01T10:00:00Z',
    event_type: 'ConductBonus',
    reason_code: 'R01',
    original_reason: '',
    score_delta: 2,
    note: '',
    tags: [],
    operator: '',
    is_valid: true,
    reverted_by: null,
    ...overrides,
  }
}

describe('aggregateConductDelta — 容器/元素守卫', () => {
  it('events={} 返回 0 不抛(缺陷形态: .filter TypeError)', () => {
    expect(() => aggregateConductDelta({} as never, '张三')).not.toThrow()
    expect(aggregateConductDelta({} as never, '张三')).toBe(0)
  })

  it('events=[null] 不抛且计入合法事件(缺陷形态: e.name TypeError)', () => {
    expect(() => aggregateConductDelta([null, makeEvent()] as never, '张三')).not.toThrow()
    expect(aggregateConductDelta([null, makeEvent()] as never, '张三')).toBe(2)
  })

  it('合法事件照常聚合(回归锚)', () => {
    const events = [makeEvent({ score_delta: 2 }), makeEvent({ event_id: 'e2', score_delta: -1 })]
    expect(aggregateConductDelta(events, '张三')).toBe(1)
  })

  it('撤销事件不计入(回归锚)', () => {
    const events = [makeEvent({ score_delta: -5, reverted_by: 'op' })]
    expect(aggregateConductDelta(events, '张三')).toBe(0)
  })

  it('空数组返回 0(回归锚)', () => {
    expect(aggregateConductDelta([], '张三')).toBe(0)
  })
})