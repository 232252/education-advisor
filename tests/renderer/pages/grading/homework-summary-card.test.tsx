// =============================================================
// HomeworkSummaryCard — 日常作业汇总卡(已交/未交、按题情况、订正清单、讲评建议)
// 纯展示组件: 吃 buildHomeworkStats 的结果(口径在 shared/homework-summary),
// 这里只钉「该显示的都显示、没有的不显示」。
// =============================================================

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { HomeworkStats } from '../../../../src/shared/homework-summary'
import { HomeworkSummaryCard } from '../../../../src/renderer/pages/Grading/components/HomeworkSummaryCard'

function statsOf(overrides: Partial<HomeworkStats> = {}): HomeworkStats {
  return {
    submitted: ['张三', '李四', '王五'],
    missing: ['赵六', '钱七'],
    rosterCount: 5,
    unassigned: 0,
    failed: 0,
    graded: 3,
    questions: [
      { questionId: 'q-1', title: '第 1 题', fullMark: 10, graded: 3, notFull: 1, zero: 1 },
      { questionId: 'q-2', title: '第 2 题', fullMark: 10, graded: 3, notFull: 2, zero: 0 },
    ],
    corrections: [
      { studentName: '张三', questions: [{ id: 'q-1', title: '第 1 题' }] },
      { studentName: '李四', questions: [{ id: 'q-2', title: '第 2 题' }] },
    ],
    ...overrides,
  }
}

describe('HomeworkSummaryCard', () => {
  it('已交/未交人数与未交名单、按题情况、订正清单、讲评建议都显示', () => {
    render(<HomeworkSummaryCard stats={statsOf()} notes="第 2 题单位换算要多讲。" />)
    expect(screen.getByText('已交 3 人')).toBeTruthy()
    expect(screen.getByText('未交 2 人')).toBeTruthy()
    expect(screen.getByText('赵六、钱七')).toBeTruthy()
    // 按题: 题名 + 没得满分人数 + 其中 0 分人数
    expect(screen.getByText('1 人没得满分（其中 1 人 0 分）')).toBeTruthy()
    expect(screen.getByText('2 人没得满分（其中 0 人 0 分）')).toBeTruthy()
    // 订正清单: 学生 → 题名
    expect(screen.getByText('张三：第 1 题')).toBeTruthy()
    expect(screen.getByText('李四：第 2 题')).toBeTruthy()
    expect(screen.getByText('第 2 题单位换算要多讲。')).toBeTruthy()
  })

  it('全班都交了写明「全班都交了」,不列名单', () => {
    render(<HomeworkSummaryCard stats={statsOf({ missing: [] })} />)
    expect(screen.getByText('全班都交了')).toBeTruthy()
  })

  it('没有班级名单时写明「没有班级名单，未交未统计」,不写「全班都交了」', () => {
    render(<HomeworkSummaryCard stats={statsOf({ missing: [], rosterCount: 0 })} />)
    expect(screen.getByText('没有班级名单，未交未统计')).toBeTruthy()
    expect(screen.queryByText('全班都交了')).toBeNull()
  })

  it('一份都还没批时写「还没有批改结果」,不写「全都做对了」,也不出按题情况', () => {
    render(
      <HomeworkSummaryCard
        stats={statsOf({
          graded: 0,
          corrections: [],
          questions: [
            { questionId: 'q-1', title: '第 1 题', fullMark: 10, graded: 0, notFull: 0, zero: 0 },
          ],
        })}
      />,
    )
    expect(screen.getByText('还没有批改结果')).toBeTruthy()
    expect(screen.queryByText('全都做对了')).toBeNull()
    expect(screen.queryByText('按题情况')).toBeNull()
    // 交收情况照旧显示(导入了卷就看得出谁交了)
    expect(screen.getByText('已交 3 人')).toBeTruthy()
  })

  it('认不出是谁的卷、批改失败的份数只在有的时候出现', () => {
    const { rerender } = render(<HomeworkSummaryCard stats={statsOf()} />)
    expect(screen.queryByText(/还没认出是谁的/)).toBeNull()
    expect(screen.queryByText(/批改失败/)).toBeNull()
    rerender(<HomeworkSummaryCard stats={statsOf({ unassigned: 2, failed: 1 })} />)
    expect(screen.getByText('有 2 份还没认出是谁的')).toBeTruthy()
    expect(screen.getByText('1 份批改失败')).toBeTruthy()
  })

  it('全都做对了: 订正清单写明「全都做对了」', () => {
    render(<HomeworkSummaryCard stats={statsOf({ corrections: [] })} />)
    expect(screen.getByText('全都做对了')).toBeTruthy()
  })

  it('还没有讲评建议时给一句说明,不留空白块', () => {
    render(<HomeworkSummaryCard stats={statsOf()} />)
    expect(screen.getByText(/批改结束后 AI 会写一段讲评建议/)).toBeTruthy()
  })
})
