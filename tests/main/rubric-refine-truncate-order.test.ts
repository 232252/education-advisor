// =============================================================
// batch 71 — cleanRefinedMarks 截断先于去重/过滤耗配额
// raw.slice(0,12) 在去重/非法过滤之前:12 条重复点+8 条有效点 →
// 仅留 1 点,后续小题扣分点全丢(违背"客观大题按小题拆"容量意图)。
// 契约: 先清洗去重,再对有效点封顶 12。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return `${tmpBase}/rubric-refine-trunc-${Date.now()}`
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('@earendil-works/pi-ai/compat', () => ({ completeSimple: vi.fn(), getEnvApiKey: () => undefined }))
vi.mock('@earendil-works/pi-ai', () => ({ parseJsonWithRepair: (s: string) => JSON.parse(s) }))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: vi.fn(),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ models: { agentRuntime: 'pi' } }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => undefined },
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: { paperFilePath: vi.fn() },
}))

import { cleanRefinedMarks } from '../../src/main/services/grading/rubric-refine'

describe('cleanRefinedMarks — 截断时机', () => {
  it('重复点占满前 12 条时,后续有效点不被截断丢弃', () => {
    const dup = Array.from({ length: 12 }, () => ({ points: -1, note: '重复点' }))
    const distinct = Array.from({ length: 8 }, (_, i) => ({ points: -1, note: `第${i + 1}小题错` }))
    const cleaned = cleanRefinedMarks([...dup, ...distinct], 100)
    // 缺陷形态: slice(0,12) 全是重复点 → 去重后仅 1 点
    // 正确: 1 重复 + 8 有效 = 9 点(≤12 封顶)
    expect(cleaned.length).toBe(9)
    expect(cleaned.some((m) => m.note === '第8小题错')).toBe(true)
  })

  it('非法点占前段时不耗有效配额', () => {
    const invalid = Array.from({ length: 12 }, () => ({ points: 0, note: '' }))
    const valid = [{ points: -2, note: '步骤缺失' }, { points: -3, note: '计算错' }]
    const cleaned = cleanRefinedMarks([...invalid, ...valid], 50)
    expect(cleaned.length).toBe(2)
  })

  it('有效点超 12 仍封顶(不回归)', () => {
    const marks = Array.from({ length: 20 }, (_, i) => ({ points: -0.5, note: `点${i}` }))
    expect(cleanRefinedMarks(marks, 100)).toHaveLength(12)
  })
})