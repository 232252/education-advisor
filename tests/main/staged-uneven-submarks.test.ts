// =============================================================
// batch 75 — 规则判分须按小题号取对应分值(不均匀分值不得按首条计)
// 缺陷: perSubQuestionMark 取首条「第N小题」presetMark 的绝对值作为
// 全体小题共用 per。教师写"第1小题2分、第2小题3分"(满分5)时 per=2
// 对所有小题生效;学生仅第2小题错 → 得 3 分(应 2 分),扣分也错标 2 分。
// 契约: 逐小题取对应分值;无对应条目回落均分。均匀场景行为不变。
// =============================================================

import { beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return `${tmpBase}/staged-uneven-${Date.now()}`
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
  loadImage: async () => { throw new Error('skip crop') },
  createCanvas: () => { throw new Error('skip crop') },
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
  perSubQuestionMark,
  ruleScoreQuestion,
} from '../../src/main/services/grading/staged-pipeline'
import type { RubricQuestion } from '../../src/shared/types'

function q(partial: Partial<RubricQuestion> & { id: string; title: string }): RubricQuestion {
  return { fullMark: 10, order: 1, ...partial }
}

beforeAll(() => {
  vi.clearAllMocks()
})

describe('规则判分 — 不均匀小题分值', () => {
  // 满分5: 第1小题2分、第2小题3分(不均匀)
  const uneven = q({
    id: 'q-1',
    title: '一、单选题（共2小题）',
    fullMark: 5,
    referenceAnswer: '1-2 BA',
    presetMarks: [
      { points: -2, note: '第1小题错' },
      { points: -3, note: '第2小题错' },
    ],
  })

  it('仅第2小题错(3分) → 得 2 分,扣分标 3 分', () => {
    const ref = parseReferenceAnswers('1-2 BA') as Map<number, string>
    const outcome = ruleScoreQuestion(uneven, ref, [
      { no: 1, value: 'B', uncertain: false },
      { no: 2, value: 'A', uncertain: false }, // 第2小题应为A,答A? 改错
    ])
    // 上面第2小题答A是对的,重写: 第2小题答B(错)
    const wrong = ruleScoreQuestion(uneven, ref, [
      { no: 1, value: 'B', uncertain: false },
      { no: 2, value: 'B', uncertain: false },
    ])
    expect(outcome.result.score).toBe(5) // 全对
    expect(wrong.result.score).toBe(2) // 5 - 3(第2小题分值)
    expect(wrong.result.deductions?.[0]?.points).toBe(3)
    expect(wrong.result.deductions?.[0]?.reason).toContain('第2小题')
  })

  it('仅第1小题错(2分) → 得 3 分,扣分标 2 分', () => {
    const ref = parseReferenceAnswers('1-2 BA') as Map<number, string>
    const wrong = ruleScoreQuestion(uneven, ref, [
      { no: 1, value: 'A', uncertain: false }, // 第1小题应B,答A错
      { no: 2, value: 'A', uncertain: false },
    ])
    expect(wrong.result.score).toBe(3) // 5 - 2
    expect(wrong.result.deductions?.[0]?.points).toBe(2)
  })

  it('两小题都错 → 得 0 分(2+3=5)', () => {
    const ref = parseReferenceAnswers('1-2 BA') as Map<number, string>
    const wrong = ruleScoreQuestion(uneven, ref, [
      { no: 1, value: 'A', uncertain: false },
      { no: 2, value: 'B', uncertain: false },
    ])
    expect(wrong.result.score).toBe(0)
  })

  it('部分小题有预设分值: 无对应条目回落均分', () => {
    // 满分6共3小题,仅第1小题标注2分;第2/3小题无标注 → 回落均分 6/3=2
    const partial = q({
      id: 'q-2',
      title: '一、单选题（共3小题）',
      fullMark: 6,
      referenceAnswer: '1-3 BAC',
      presetMarks: [{ points: -2, note: '第1小题错' }],
    })
    const ref = parseReferenceAnswers('1-3 BAC') as Map<number, string>
    const wrong = ruleScoreQuestion(partial, ref, [
      { no: 1, value: 'B', uncertain: false },
      { no: 2, value: 'B', uncertain: false }, // 第2小题应A错,回落均分2
      { no: 3, value: 'C', uncertain: false },
    ])
    expect(wrong.result.score).toBe(4) // 6 - 2
  })

  it('均匀分值场景行为不变(回归锚)', () => {
    const uniform = q({
      id: 'q-3',
      title: '一、单选题（每小题6分，共5小题）',
      fullMark: 30,
      referenceAnswer: '1-5 BACDA',
      presetMarks: [
        { points: -6, note: '第1小题错' },
        { points: -6, note: '第2小题错' },
      ],
    })
    expect(perSubQuestionMark(uniform, 5)).toBe(6)
    const ref = parseReferenceAnswers('1-5 BACDA') as Map<number, string>
    const wrong = ruleScoreQuestion(uniform, ref, [
      { no: 1, value: 'B', uncertain: false },
      { no: 2, value: 'D', uncertain: false },
      { no: 3, value: 'C', uncertain: false },
      { no: 4, value: '', uncertain: false },
      { no: 5, value: 'A', uncertain: false },
    ])
    expect(wrong.result.score).toBe(18) // 错2/5 → 30-12
  })
})