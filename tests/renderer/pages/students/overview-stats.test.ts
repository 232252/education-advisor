// =============================================================
// computeOverviewStats — 学生概览加/扣分计数与趋势
// 必须与 EAA 核心同口径排除已撤销事件(reverted=true /
// reason_code=REVERT),否则撤销后计数虚高、趋势线把无效补偿也累加。
// =============================================================

import type { EAAHistoryEvent } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { computeOverviewStats } from '../../../../src/renderer/pages/Students/tabs/overview-stats'

let seq = 0
function rec(overrides: Partial<EAAHistoryEvent>): EAAHistoryEvent {
  seq += 1
  return {
    event_id: `ev-${seq}`,
    timestamp: '2026-01-01T00:00:00Z',
    event_type: 'score',
    reason_code: 'LATE',
    score_delta: 0,
    cumulative: 0,
    note: '',
    tags: [],
    reverted: false,
    ...overrides,
  } as EAAHistoryEvent
}

describe('computeOverviewStats', () => {
  it('空事件返回零计数与空趋势', () => {
    const s = computeOverviewStats([])
    expect(s.bonusCount).toBe(0)
    expect(s.deductCount).toBe(0)
    expect(s.timeline.dates).toEqual([])
    expect(s.timeline.scores).toEqual([])
  })

  it('正常加扣分计数', () => {
    const s = computeOverviewStats([
      rec({ score_delta: 3 }),
      rec({ score_delta: -2 }),
      rec({ score_delta: 5 }),
    ])
    expect(s.bonusCount).toBe(2)
    expect(s.deductCount).toBe(1)
  })

  it('撤销对不计入加扣分(与核心同口径)', () => {
    const s = computeOverviewStats([
      rec({ event_id: 'orig', score_delta: -2, reverted: true }),
      rec({ event_id: 'rev-1', score_delta: 2, reason_code: 'REVERT' }),
    ])
    expect(s.bonusCount).toBe(0)
    expect(s.deductCount).toBe(0)
  })

  it('reverted=true 的事件不计入', () => {
    const s = computeOverviewStats([rec({ score_delta: -2, reverted: true })])
    expect(s.deductCount).toBe(0)
  })

  it('趋势线排除撤销事件,只累加有效分变动', () => {
    const s = computeOverviewStats([
      rec({ score_delta: 3, timestamp: '2026-01-01T00:00:00Z' }),
      rec({ event_id: 'orig', score_delta: -2, reverted: true, timestamp: '2026-01-02T00:00:00Z' }),
      rec({ event_id: 'rev-1', score_delta: 2, reason_code: 'REVERT', timestamp: '2026-01-03T00:00:00Z' }),
      rec({ score_delta: 1, timestamp: '2026-01-04T00:00:00Z' }),
    ])
    // 有效事件: +3, +1 → 累计 3, 4
    expect(s.timeline.scores).toEqual([3, 4])
  })
})