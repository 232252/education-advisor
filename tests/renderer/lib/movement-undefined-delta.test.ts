// batch 138 — summarizeScoreMovement/summarizeSubjects 仅判 ===null
// undefined delta(损坏缓存/旧持久化形状)落入 else flat++,"未录入"被计为
// 持平;同仓 class-grades-ai-prompt 用 != null 口径不一。契约: == null 兼判。

import { describe, expect, it } from 'vitest'
import { summarizeSubjects } from '../../../src/renderer/lib/academics/comparison'
import { summarizeScoreMovement } from '../../../src/renderer/pages/Classes/lib/grade-movement'

describe('summarizeScoreMovement — undefined 兼判', () => {
  it('undefined delta 不计入持平(缺陷形态: 未录入计为持平)', () => {
    const r = summarizeScoreMovement([{ totalScoreDelta: undefined } as never])
    expect(r.improved).toBe(0)
    expect(r.declined).toBe(0)
    expect(r.flat).toBe(0)
  })

  it('null delta 照常忽略(回归锚)', () => {
    const r = summarizeScoreMovement([{ totalScoreDelta: null }])
    expect(r.flat).toBe(0)
  })

  it('合法 delta 照常计数(回归锚)', () => {
    const r = summarizeScoreMovement([
      { totalScoreDelta: 5 },
      { totalScoreDelta: -3 },
      { totalScoreDelta: 0 },
    ])
    expect(r.improved).toBe(1)
    expect(r.declined).toBe(1)
    expect(r.flat).toBe(1)
  })
})

describe('summarizeSubjects — undefined 兼判', () => {
  it('undefined scoreDelta 不计入持平(缺陷形态: 未录入计为持平)', () => {
    const r = summarizeSubjects([{ scoreDelta: undefined } as never])
    expect(r.improved).toBe(0)
    expect(r.declined).toBe(0)
    expect(r.unchanged).toBe(0)
  })

  it('null scoreDelta 照常忽略(回归锚)', () => {
    const r = summarizeSubjects([{ scoreDelta: null } as never])
    expect(r.unchanged).toBe(0)
  })

  it('合法 delta 照常计数(回归锚)', () => {
    const r = summarizeSubjects([
      { scoreDelta: 5 } as never,
      { scoreDelta: -3 } as never,
      { scoreDelta: 0 } as never,
    ])
    expect(r.improved).toBe(1)
    expect(r.declined).toBe(1)
    expect(r.unchanged).toBe(1)
  })
})