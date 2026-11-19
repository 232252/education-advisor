// batch 137 — 家校沟通纯函数畸形事件崩溃
// formatEventsForPrompt/splitEventsForParent 对 EAA CLI 外部 JSON 直接
// events.filter(e => !e.reverted) + b.timestamp.localeCompare:
// events:[null] 或缺 timestamp 即 TypeError。buildCommunicationPrompt 在
// try 之外调用,异常成未处理 rejection 按钮无反馈;打印报告路径同样崩。

import type { EAAHistoryEvent, EAAStudent, StudentProfileData } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { buildCommunicationPrompt, splitEventsForParent } from '../../../../src/renderer/pages/Students/lib/home-school'

function mkStudent(): EAAStudent {
  return {
    name: '张三',
    entity_id: 'e1',
    score: 82.5,
    delta: 3.2,
    risk: '中',
    status: 'Active',
    events_count: 12,
    groups: [],
    roles: [],
    class_id: 'G7-3',
  }
}

function mkEvent(id: string, type: 'ConductBonus' | 'ConductDeduct', ts: string): EAAHistoryEvent {
  return {
    event_id: id,
    timestamp: ts,
    event_type: type,
    reason_code: 'R01',
    score_delta: type === 'ConductBonus' ? 2 : -2,
    cumulative: 80,
    note: '课堂表现',
    tags: [],
    reverted: false,
  }
}

const PROFILE: StudentProfileData = { parentName: '李四' }
const good = mkEvent('e-good', 'ConductBonus', '2026-11-01T10:00:00Z')

describe('splitEventsForParent — 畸形事件守卫', () => {
  it('events:[null] 不抛且保留合法事件(缺陷形态: e.reverted TypeError)', () => {
    expect(() => splitEventsForParent([null, good] as never)).not.toThrow()
    const groups = splitEventsForParent([null, good] as never)
    expect(groups.highlights.length).toBe(1)
    expect(groups.highlights[0]?.event_id).toBe('e-good')
  })

  it('缺 timestamp 的事件被过滤不抛(缺陷形态: localeCompare TypeError)', () => {
    const noTs = { ...good, event_id: 'e-no-ts', timestamp: undefined }
    const groups = splitEventsForParent([noTs, good] as never)
    expect(groups.highlights.length).toBe(1)
    expect(groups.highlights[0]?.event_id).toBe('e-good')
  })

  it('timestamp 非字符串同样过滤', () => {
    const badTs = { ...good, event_id: 'e-bad-ts', timestamp: 123 }
    const groups = splitEventsForParent([badTs, good] as never)
    expect(groups.highlights.length).toBe(1)
  })

  it('合法事件照常分组(回归锚)', () => {
    const deduct = mkEvent('e-deduct', 'ConductDeduct', '2026-11-02T10:00:00Z')
    const groups = splitEventsForParent([good, deduct])
    expect(groups.highlights.length).toBe(1)
    expect(groups.concerns.length).toBe(1)
  })
})

describe('buildCommunicationPrompt — 畸形事件守卫', () => {
  it('events:[null] 不抛(缺陷形态: 未处理 rejection 按钮无反馈)', () => {
    expect(() =>
      buildCommunicationPrompt(
        { student: mkStudent(), events: [null, good] as never, profileData: PROFILE },
        'phone',
        'praise',
      ),
    ).not.toThrow()
    const prompt = buildCommunicationPrompt(
      { student: mkStudent(), events: [null, good] as never, profileData: PROFILE },
      'phone',
      'praise',
    )
    expect(prompt).toContain('课堂表现')
  })

  it('空事件照常占位(回归锚)', () => {
    const prompt = buildCommunicationPrompt(
      { student: mkStudent(), events: [], profileData: PROFILE },
      'phone',
      'praise',
    )
    expect(prompt).toContain('暂无事件记录')
  })
})