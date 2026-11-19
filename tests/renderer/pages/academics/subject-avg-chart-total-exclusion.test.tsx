// batch 140 — 科目均分柱状图未排除「总分」科目(batch90 同族漏网)
// subjects.map 无 isTotalSubjectId 过滤;publish 把 TOTAL_SUBJECT_ID 写进
// exam.subjects,OverviewTab 经 mergeExamSubjects 补齐后传入。总分柱量级
// 数倍压扁单科柱 — 与 batch90 修复的 computeExamSubjectAvgs 完全同型。

import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TOTAL_SUBJECT_ID } from '../../../../src/shared/academic-totals'
import type { GradeRecord, SubjectDef } from '../../../../src/shared/types'

const captured = vi.hoisted(() => ({ option: null as null | { xAxis?: { data?: string[] } } }))

vi.mock('../../../../src/renderer/components/charts/ChartCard', () => ({
  ChartCard: (props: { option: unknown }) => {
    captured.option = props.option as never
    return null
  },
}))
vi.mock('../../../../src/renderer/hooks/useChartTheme', () => ({
  useChartTheme: () => ({}),
  CHART_BRAND: { green: '#0f0' },
}))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, d?: string) => d ?? _k }),
}))

import { SubjectAvgChartCard } from '../../../../src/renderer/pages/Academics/components/overview/SubjectAvgChartCard'

function grade(subjectId: string, score: number): GradeRecord {
  return { studentName: '张三', examId: 'ex', subjectId, score } as GradeRecord
}

const subjects: SubjectDef[] = [
  { id: 'chinese', name: '语文' },
  { id: 'math', name: '数学' },
  { id: TOTAL_SUBJECT_ID, name: '总分' },
] as SubjectDef[]

describe('SubjectAvgChartCard — 总分排除', () => {
  it('X 轴不含总分科目(缺陷形态: 总分柱压扁单科)', () => {
    captured.option = null
    render(
      <SubjectAvgChartCard
        subjects={subjects}
        grades={[grade('chinese', 80), grade('math', 60), grade(TOTAL_SUBJECT_ID, 140)]}
      />,
    )
    const names = captured.option?.xAxis?.data ?? []
    expect(names).toContain('语文')
    expect(names).toContain('数学')
    expect(names).not.toContain('总分')
  })
})