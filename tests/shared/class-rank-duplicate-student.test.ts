// batch 138 — applyAutoClassRanks 同名重复记录仍参与排名
// distinctStudents 用 Set 判 ≥2,但 scoredIdx 不去重:同学生两条记录
// (补录/导入重复)+另一学生 → 重复行占两个名次,把他人挤到第 3。
// 头注释规则按"distinct students",实现按行。契约: 同名保留最高分参与排名。

import { describe, expect, it } from 'vitest'
import { applyAutoClassRanks } from '../../src/shared/class-rank'

describe('applyAutoClassRanks — 同名重复记录', () => {
  it('同学生两条记录不占两个名次(缺陷形态: B 被挤到第 3)', () => {
    const out = applyAutoClassRanks([
      { examId: 'e1', subjectId: 'math', studentName: 'A', score: 90 },
      { examId: 'e1', subjectId: 'math', studentName: 'A', score: 95 },
      { examId: 'e1', subjectId: 'math', studentName: 'B', score: 80 },
    ])
    const b = out.find((r) => r.studentName === 'B')
    expect(b?.classRank).toBe(2)
  })

  it('同名最高分代表该生排名', () => {
    const out = applyAutoClassRanks([
      { examId: 'e1', subjectId: 'math', studentName: 'A', score: 90 },
      { examId: 'e1', subjectId: 'math', studentName: 'A', score: 95 },
      { examId: 'e1', subjectId: 'math', studentName: 'B', score: 80 },
    ])
    const aRows = out.filter((r) => r.studentName === 'A')
    // A 的最高分 95 应排第 1
    expect(aRows.some((r) => r.classRank === 1)).toBe(true)
  })

  it('不重名照常竞争排名(回归锚)', () => {
    const out = applyAutoClassRanks([
      { examId: 'e1', subjectId: 'math', studentName: 'A', score: 90 },
      { examId: 'e1', subjectId: 'math', studentName: 'B', score: 95 },
      { examId: 'e1', subjectId: 'math', studentName: 'C', score: 95 },
    ])
    const byName = Object.fromEntries(out.map((r) => [r.studentName, r.classRank]))
    expect(byName.B).toBe(1)
    expect(byName.C).toBe(1)
    expect(byName.A).toBe(3)
  })

  it('单学生组保留手填排名(回归锚)', () => {
    const out = applyAutoClassRanks([
      { examId: 'e1', subjectId: 'math', studentName: 'A', score: 90, classRank: 7 },
    ])
    expect(out[0]?.classRank).toBe(7)
  })
})