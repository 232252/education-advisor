// =============================================================
// batch 63 — 部分解析参考答案致判分失真(扣分翻倍/白送分)
// 题名无小题数信息时 expectedSubCountOf=undefined,
// "1-5 BACDA 6-10 CCDB"(第二区段长度对不上被跳过)解析出 5 题:
// ①per=满分/ref.size=30/5=6(真实每小题 3 分),错 1 题扣 6 分;
// ②6-10 小题从不比对,全错也白送分;转写 prompt 还谎报"共 5 小题"。
// 契约: 结构化形态存在缺口(题号不连续/长度跳过)且无期望值 →
//       isRuleScoreable=false 回落模型批改;完整解析仍走规则判分。
//       ruleScoreQuestion 每题分值按题名期望小题数(有则优先)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import type { RubricQuestion } from '@shared/types'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return `${tmpBase}/staged-partial-ref-test-${Date.now()}`
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: vi.fn(),
  getEnvApiKey: () => undefined,
}))
vi.mock('@earendil-works/pi-ai', () => ({
  parseJsonWithRepair: (s: string) => JSON.parse(s),
}))
vi.mock('@napi-rs/canvas', () => ({
  loadImage: async () => {
    throw new Error('skip crop in test')
  },
  createCanvas: () => {
    throw new Error('skip crop in test')
  },
}))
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

import {
  isRuleScoreable,
  parseReferenceAnswers,
  ruleScoreQuestion,
} from '../../src/main/services/grading/staged-pipeline'

function q(partial: Partial<RubricQuestion> & { id: string; title: string }): RubricQuestion {
  return { fullMark: 10, order: 1, ...partial }
}

describe('isRuleScoreable — 无期望值时的结构化缺口守卫', () => {
  it('半坏区段(6-10 只有 4 字符)无期望值 → 回落模型,不按 5 题判分', () => {
    const question = q({
      id: 'a',
      title: '一、单选题',
      fullMark: 30,
      referenceAnswer: '1-5 BACDA 6-10 CCDB',
    })
    // 缺陷形态: 解析出 5 题即放行 → per=6 扣分翻倍 + 6-10 白送分
    expect(isRuleScoreable(question)).toBe(false)
  })

  it('完整区段无期望值仍走规则判分(不误伤)', () => {
    const question = q({
      id: 'b',
      title: '一、单选题',
      fullMark: 30,
      referenceAnswer: '1-5 BACDA 6-10 CCDAB',
    })
    expect(isRuleScoreable(question)).toBe(true)
  })

  it('裸序列/判断序列无期望值照旧接受(兜底地位不变)', () => {
    expect(isRuleScoreable(q({ id: 'c', title: '判断题', referenceAnswer: '√×√√' }))).toBe(true)
    expect(
      isRuleScoreable(q({ id: 'd', title: '一、单选题', fullMark: 25, referenceAnswer: 'BACDA' })),
    ).toBe(true)
  })

  it('逐题对缺号(1.B 2.A 4.D 缺 3)无期望值 → 回落模型', () => {
    const question = q({
      id: 'e',
      title: '一、单选题',
      fullMark: 20,
      referenceAnswer: '1.B 2.A 4.D',
    })
    expect(isRuleScoreable(question)).toBe(false)
  })

  it('有期望值时仍按期望收紧(既有契约不变)', () => {
    const title = '一、单选题（每小题5分，共10小题）'
    expect(
      isRuleScoreable(q({ id: 'f', title, fullMark: 50, referenceAnswer: '1-5 BACDA 6-10 CCDB' })),
    ).toBe(false)
    expect(
      isRuleScoreable(q({ id: 'g', title, fullMark: 50, referenceAnswer: '1-5 BACDA 6-10 CCDAB' })),
    ).toBe(true)
  })
})

describe('ruleScoreQuestion — 每题分值按真实小题数', () => {
  it('题名含每小题分值时,即使 ref 条目不全也按真实 per 扣分', () => {
    // 防御纵深: 直接调判分(绕过规划守卫)时 per 不得按 ref.size 虚增
    const question = q({
      id: 'h',
      title: '一、单选题（每小题3分）',
      fullMark: 30,
      referenceAnswer: '1-5 BACDA',
    })
    const ref = parseReferenceAnswers('1-5 BACDA') as Map<number, string>
    const outcome = ruleScoreQuestion(question, ref, [
      { no: 1, value: 'A', uncertain: false }, // 错(应 B)
      { no: 2, value: 'A', uncertain: false },
      { no: 3, value: 'C', uncertain: false },
      { no: 4, value: 'D', uncertain: false },
      { no: 5, value: 'A', uncertain: false },
    ])
    // 真实 per=3(题名推导 10 小题): 错 1 题扣 3 → 27;缺陷形态 per=6 → 24
    expect(outcome.result.score).toBe(27)
  })
})