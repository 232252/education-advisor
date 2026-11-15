// =============================================================
// batch 34 — 家校输出须排除 REVERT 补偿事件
// Rust 撤销产生补偿事件 is_valid=true/reverted_by=None/reason_code=REVERT,
// 仅按 !e.reverted 过滤漏排:撤销扣分被当亮点、撤销加分被当真实扣分喂 AI。
// 契约: formatEventsForPrompt/splitEventsForParent 排除 REVERT(与 overview-stats 同口径)。
// =============================================================

import { describe, expect, it } from 'vitest'
import type { EAAHistoryEvent } from '@shared/types'
import {
  buildCommunicationPrompt,
  splitEventsForParent,
} from '../../../../src/renderer/pages/Students/lib/home-school'

function ev(over: Partial<EAAHistoryEvent>): EAAHistoryEvent {
  return {
    event_id: 'e1',
    name: '张三',
    entity_id: 'ent-1',
    timestamp: '2026-01-01T00:00:00Z',
    event_type: 'ConductBonus',
    reason_code: 'R1',
    original_reason: 'r',
    score_delta: 1,
    note: '',
    tags: [],
    operator: 'op',
    is_valid: true,
    reverted_by: null,
    reverted: false,
    ...over,
  } as EAAHistoryEvent
}

describe('splitEventsForParent — REVERT 补偿排除', () => {
  it('REVERT 补偿事件不进亮点/关注', () => {
    const events = [
      ev({ event_id: 'real-bonus', event_type: 'ConductBonus', note: '真实加分' }),
      ev({ event_id: 'revert-deduct', event_type: 'ConductBonus', reason_code: 'REVERT', note: '撤销扣分补偿' }),
      ev({ event_id: 'real-deduct', event_type: 'ConductDeduct', note: '真实扣分' }),
      ev({ event_id: 'revert-bonus', event_type: 'ConductDeduct', reason_code: 'REVERT', note: '撤销加分补偿' }),
    ]
    const { highlights, concerns } = splitEventsForParent(events)
    expect(highlights.map((e) => e.event_id)).toEqual(['real-bonus'])
    expect(concerns.map((e) => e.event_id)).toEqual(['real-deduct'])
  })
})

describe('buildCommunicationPrompt — REVERT 补偿排除', () => {
  it('prompt 事件记录不含 REVERT 补偿', () => {
    const events = [
      ev({ event_id: 'real', note: '真实表现' }),
      ev({ event_id: 'comp', reason_code: 'REVERT', note: '补偿事件不应出现' }),
    ]
    const prompt = buildCommunicationPrompt(
      { student: { name: '张三', score: 100, delta: 0, risk: '低', events_count: 2, class_id: null } as never, events, profileData: {} as never },
      'phone',
      'praise',
    )
    expect(prompt).toContain('真实表现')
    expect(prompt).not.toContain('补偿事件不应出现')
  })
})