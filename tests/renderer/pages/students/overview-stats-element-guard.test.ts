// batch 139 — computeOverviewStats 无元素守卫(batch137 home-school 同数据源漏网)
// EAA CLI 外部 JSON 含 null 元素时 e.reverted TypeError,整页概览崩
// (OverviewTab 直调);score_delta:null → cumulative NaN 污染趋势线。
// 同源 home-school 已加 isValidEvent,本函数未加。

import type { EAAHistoryEvent } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { computeOverviewStats } from '../../../../src/renderer/pages/Students/tabs/overview-stats'

function rec(overrides: Partial<EAAHistoryEvent>): EAAHistoryEvent {
  return {
    event_id: 'e1',
    timestamp: '2026-11-01T10:00:00Z',
    event_type: 'ConductBonus',
    reason_code: 'R01',
    score_delta: 2,
    cumulative: 80,
    note: '课堂表现',
    tags: [],
    reverted: false,
    ...overrides,
  }
}

describe('computeOverviewStats — 元素守卫', () => {
  it('events:[null] 不抛且计数正确(缺陷形态: e.reverted TypeError)', () => {
    expect(() => computeOverviewStats([null, rec({})] as never)).not.toThrow()
    const s = computeOverviewStats([null, rec({})] as never)
    expect(s.bonusCount).toBe(1)
    expect(s.deductCount).toBe(0)
  })

  it('score_delta:null 不污染趋势线(缺陷形态: cumulative NaN)', () => {
    const s = computeOverviewStats([
      rec({ score_delta: null as never }),
      rec({ event_id: 'e2', score_delta: 3 }),
    ])
    expect(s.timeline.scores.every((v) => Number.isFinite(v))).toBe(true)
  })

  it('缺 timestamp 事件过滤不抛', () => {
    const noTs = rec({ timestamp: undefined as never })
    expect(() => computeOverviewStats([noTs, rec({ event_id: 'e2' })])).not.toThrow()
  })

  it('合法事件照常(回归锚)', () => {
    const s = computeOverviewStats([rec({ score_delta: 2 }), rec({ event_id: 'e2', score_delta: -1 })])
    expect(s.bonusCount).toBe(1)
    expect(s.deductCount).toBe(1)
  })

  it('撤销事件不计入(回归锚)', () => {
    const s = computeOverviewStats([rec({ score_delta: -2, reverted: true })])
    expect(s.deductCount).toBe(0)
  })
})