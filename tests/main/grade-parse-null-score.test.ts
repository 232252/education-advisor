// =============================================================
// batch 77 — 批改解析: Number(null/''/[]/false)=0 不得静默判零分
// 缺陷: parseStagedGradeResponse/parseGradeResponse 用 Number(r.score),
// 模型输出 {"score":null}(未作答/读不清常见)、""、[]、false 时得 0,
// isFinite(0) 通过 → 静默记 0 分并可过发布门槛;只有键缺失(undefined→NaN)
// 才 throw/continue。契约: score 须为有限数值,非数值拒绝(不判零)。
// =============================================================

import { beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return `${tmpBase}/grade-parse-null-${Date.now()}`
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

import { parseStagedGradeResponse } from '../../src/main/services/grading/staged-pipeline'
import { parseGradeResponse } from '../../src/main/services/grading/grading-pipeline'
import type { RubricQuestion } from '../../src/shared/types'

const Q: RubricQuestion = { id: 'q-1', title: '解答题', fullMark: 10, order: 1 }

beforeAll(() => {
  vi.clearAllMocks()
})

describe('parseStagedGradeResponse — 非数值分数拒绝', () => {
  it.each([['null', '{"score":null}'], ['空串', '{"score":""}'], ['数组', '{"score":[]}'], ['布尔', '{"score":false}']])(
    'score 为 %s → 抛错(不静默判零)',
    (_label, text) => {
      expect(() => parseStagedGradeResponse(text as string, Q)).toThrow()
    },
  )

  it('合法数值分数正常解析(回归锚)', () => {
    const r = parseStagedGradeResponse('{"score":7}', Q)
    expect(r.score).toBe(7)
  })

  it('score 键缺失 → 抛错(回归锚)', () => {
    expect(() => parseStagedGradeResponse('{"evidence":"x"}', Q)).toThrow()
  })

  it('评分点选择优先于 score(回归锚)', () => {
    const qm: RubricQuestion = {
      ...Q,
      presetMarks: [{ points: -3, note: '步骤错' }],
    }
    const r = parseStagedGradeResponse('{"score":null,"marks":[0]}', qm)
    expect(r.score).toBe(7) // 10 - 3
  })
})

describe('parseGradeResponse — 非数值分数丢弃', () => {
  const rubric: RubricQuestion[] = [Q]

  it('score 为 null 的题目被丢弃(不判零)', () => {
    // 唯一题目 score=null → 无可识别得分 → 抛错
    expect(() => parseGradeResponse('{"questions":[{"questionId":"q-1","score":null}]}', rubric)).toThrow()
  })

  it('合法题目正常解析,null 题目丢弃(回归锚)', () => {
    const rubric2: RubricQuestion[] = [Q, { id: 'q-2', title: '二', fullMark: 5, order: 2 }]
    const r = parseGradeResponse(
      '{"questions":[{"questionId":"q-1","score":8},{"questionId":"q-2","score":null}]}',
      rubric2,
    )
    expect(r.questions).toHaveLength(1)
    expect(r.questions[0]?.score).toBe(8)
    expect(r.totalScore).toBe(8)
  })
})