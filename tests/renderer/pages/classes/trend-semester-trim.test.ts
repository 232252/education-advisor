// batch 141 — pickTrendExams 学期 trim 不对称
// anchor 取 semester?.trim(),过滤却用未 trim 的 e.semester === semester。
// anchor 学期带空白(' s1 ')而其余干净时,same 集不含 anchor 自身 → 趋势图
// 静默排除当前选中考试;反向则 same 只剩 anchor 退化为跨学期混排。

import { describe, expect, it } from 'vitest'
import { pickTrendExams } from '../../../../src/renderer/pages/Classes/lib/class-avg-trend'
import type { ExamDef } from '../../../../src/shared/types'

function exam(id: string, date: string, semester?: string): ExamDef {
  return { id, name: 'E-' + id, date, semester } as ExamDef
}

describe('pickTrendExams — 学期 trim 对称', () => {
  it('anchor 学期带空白仍含自身与同学期考试(缺陷形态: 排除 anchor)', () => {
    const exams = [
      exam('a', '2026-01-01', ' s1 '),
      exam('b', '2026-02-01', 's1'),
      exam('c', '2026-03-01', 's1'),
    ]
    const picked = pickTrendExams(exams, 'a')
    expect(picked.map((e) => e.id)).toContain('a')
    expect(picked.map((e) => e.id)).toContain('b')
    expect(picked.map((e) => e.id)).toContain('c')
  })

  it('其余考试学期带空白 anchor 干净仍匹配', () => {
    const exams = [
      exam('a', '2026-01-01', 's1'),
      exam('b', '2026-02-01', ' s1 '),
      exam('c', '2026-03-01', 's1'),
    ]
    const picked = pickTrendExams(exams, 'a')
    expect(picked.map((e) => e.id)).toContain('b')
  })

  it('干净学期照常(回归锚)', () => {
    const exams = [
      exam('a', '2026-01-01', 's1'),
      exam('b', '2026-02-01', 's1'),
      exam('c', '2026-03-01', 's2'),
    ]
    const picked = pickTrendExams(exams, 'a')
    expect(picked.map((e) => e.id)).toEqual(['a', 'b'])
  })
})