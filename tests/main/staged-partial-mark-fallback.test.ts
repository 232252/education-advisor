// =============================================================
// batch 104 — 规则判分部分标注回落错误 + 转写小题号类型强转
// ① perSubQuestionMark 取首条「第N小题」分值作全体 per:部分标注时
//    未覆盖小题回落 per=首条分值而非均分。满分6共3小题仅标"第1小题-4",
//    第2小题错 → 扣4得2(应扣均分2得4)。batch75 测试用 -2 恰等于均分
//    6/3 掩盖缺陷。契约: 有标注但未覆盖的小题回落均分。
// ② parseTranscribeResponse Number(no): no:true→1、['2']→2 被收为
//    小题号(batch77 只修 score 类型同型漏网),评分串题。
//    契约: 非 number/非纯数字字符串的小题号拒收。
// =============================================================

import { beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return `${tmpBase}/staged-partial-${Date.now()}`
      throw new Error(`Unexpected path: ${name}`)
    }),
    completeSimple: vi.fn(),
    paperFilePath: vi.fn(),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: mocks.completeSimple,
  getEnvApiKey: () => undefined,
}))
vi.mock('@earendil-works/pi-ai', () => ({ parseJsonWithRepair: (s: string) => JSON.parse(s) }))
vi.mock('@napi-rs/canvas', () => ({
  loadImage: async () => {
    throw new Error('skip crop')
  },
  createCanvas: () => {
    throw new Error('skip crop')
  },
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeSimple(...args),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ models: { agentRuntime: 'pi' } }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => undefined },
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: { paperFilePath: mocks.paperFilePath },
}))

import {
  parseReferenceAnswers,
  parseTranscribeResponse,
  ruleScoreQuestion,
} from '../../src/main/services/grading/staged-pipeline'
import type { RubricQuestion } from '../../src/shared/types'

function q(partial: Partial<RubricQuestion> & { id: string; title: string }): RubricQuestion {
  return { fullMark: 10, order: 1, ...partial }
}

beforeAll(() => {
  vi.clearAllMocks()
})

describe('规则判分 — 部分标注回落均分', () => {
  // 满分6共3小题,仅第1小题标注4分(≠均分2);第2/3小题无标注
  const partial = q({
    id: 'q-1',
    title: '一、单选题（共3小题）',
    fullMark: 6,
    referenceAnswer: '1-3 BAC',
    presetMarks: [{ points: -4, note: '第1小题错' }],
  })

  it('未覆盖小题错 → 扣均分2得4(缺陷形态: 按首条4扣得2)', () => {
    const ref = parseReferenceAnswers('1-3 BAC') as Map<number, string>
    const wrong = ruleScoreQuestion(partial, ref, [
      { no: 1, value: 'B', uncertain: false },
      { no: 2, value: 'B', uncertain: false }, // 第2小题应A错,无标注 → 均分2
      { no: 3, value: 'C', uncertain: false },
    ])
    expect(wrong.result.score).toBe(4) // 6 - 2
    expect(wrong.result.deductions?.[0]?.points).toBe(2)
  })

  it('已标注小题错仍按标注扣(回归锚)', () => {
    const ref = parseReferenceAnswers('1-3 BAC') as Map<number, string>
    const wrong = ruleScoreQuestion(partial, ref, [
      { no: 1, value: 'A', uncertain: false }, // 第1小题应B错,标注4
      { no: 2, value: 'A', uncertain: false },
      { no: 3, value: 'C', uncertain: false },
    ])
    expect(wrong.result.score).toBe(2) // 6 - 4
  })

  it('完全无标注均分不变(回归锚)', () => {
    const plain = q({
      id: 'q-2',
      title: '一、单选题（共3小题）',
      fullMark: 6,
      referenceAnswer: '1-3 BAC',
    })
    const ref = parseReferenceAnswers('1-3 BAC') as Map<number, string>
    const wrong = ruleScoreQuestion(plain, ref, [
      { no: 1, value: 'B', uncertain: false },
      { no: 2, value: 'B', uncertain: false },
      { no: 3, value: 'C', uncertain: false },
    ])
    expect(wrong.result.score).toBe(4)
  })
})

describe('parseTranscribeResponse — 小题号类型守卫', () => {
  it('no:true 不被强转为1(缺陷形态: Number(true)=1 串题)', () => {
    expect(() => parseTranscribeResponse('{"answers":[{"no":true,"value":"B"}]}')).toThrow()
  })

  it("no:['2'] 不被强转为2", () => {
    expect(() => parseTranscribeResponse('{"answers":[{"no":["2"],"value":"B"}]}')).toThrow()
  })

  it('no:null/空串拒收', () => {
    expect(() => parseTranscribeResponse('{"answers":[{"no":null,"value":"B"}]}')).toThrow()
    expect(() => parseTranscribeResponse('{"answers":[{"no":"","value":"B"}]}')).toThrow()
  })

  it('合法 number 与纯数字字符串照常(回归锚)', () => {
    const items = parseTranscribeResponse('{"answers":[{"no":1,"value":"B"},{"no":"2","value":"A"}]}')
    expect(items.map((i) => i.no)).toEqual([1, 2])
  })
})
