// =============================================================
// batch 72 — PapersTable 一键采纳/建议按钮不得绕过并入确认
// 单份指派(handleSelectStudent)遇同生已有可并卷(无 AI 结果)会先弹
// 三选(并入续页/另立一份/取消);但 applyAllSuggestions 与状态列
// 「建议：X」按钮直接 onAssign → 同一学生出现两份独立卷(双卷)。
// 契约: 批量/建议路径与单份路径同口径 — 遇冲突先出三选,不直接指派。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { EAAStudent, GradingPaper, GradingTask } from '../../../../src/shared/types'

vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))

import { PapersTable } from '../../../../src/renderer/pages/Grading/components/PapersTable'

function makeStudent(name: string): EAAStudent {
  return {
    name,
    entity_id: `ent_${name}`,
    score: 100,
    delta: 0,
    risk: 'low',
    status: 'Active',
    events_count: 0,
    groups: [],
    roles: [],
    class_id: 'G7-1',
  } as EAAStudent
}

function makePaper(id: string, fileName: string, studentName: string | null): GradingPaper {
  return {
    id,
    studentName,
    files: [{ name: fileName, path: `/tmp/${fileName}`, storedName: fileName }],
    uploadedAt: '2026-11-16T00:00:00.000Z',
    status: 'unassigned',
  } as unknown as GradingPaper
}

/** 张三名下已有卷 p1(无 ai);p2 文件名含张三 → 建议归属张三(冲突场景) */
function makeTask(): GradingTask {
  return {
    id: 'task-1',
    name: '第一单元测验',
    semester: '2026-1',
    status: 'draft',
    rubric: [],
    papers: [makePaper('p1', '张三-a.jpg', '张三'), makePaper('p2', '张三-b.jpg', null)],
    createdAt: '2026-11-16T00:00:00.000Z',
    updatedAt: '2026-11-16T00:00:00.000Z',
  } as unknown as GradingTask
}

const STUDENTS = [makeStudent('张三'), makeStudent('李四')]

function setup() {
  const onAssign = vi.fn(async () => true)
  const onMerge = vi.fn(async () => true)
  render(
    <PapersTable
      task={makeTask()}
      students={STUDENTS}
      busy={false}
      onImport={vi.fn(async () => true)}
      onAssign={onAssign}
      onRemove={vi.fn(async () => true)}
      onMerge={onMerge}
    />,
  )
  return { onAssign, onMerge }
}

describe('PapersTable — 一键采纳遇同生已有卷必须先出并入三选', () => {
  it('应用全部建议: 冲突卷不直接指派,弹出并入确认', async () => {
    const { onAssign, onMerge } = setup()
    fireEvent.click(screen.getByText(/应用全部建议/))
    // 不得直接指派冲突卷(缺陷形态: onAssign 被调,双卷成立)
    await waitFor(() => {
      expect(screen.getByText('并入续页')).toBeTruthy()
    })
    expect(onAssign).not.toHaveBeenCalled()
    expect(onMerge).not.toHaveBeenCalled()
  })

  it('三选选「并入续页」→ 走 onMerge 并入已有卷,不另立', async () => {
    const { onAssign, onMerge } = setup()
    fireEvent.click(screen.getByText(/应用全部建议/))
    await waitFor(() => expect(screen.getByText('并入续页')).toBeTruthy())
    fireEvent.click(screen.getByText('并入续页'))
    await waitFor(() => expect(onMerge).toHaveBeenCalledTimes(1))
    expect(onMerge).toHaveBeenCalledWith('task-1', 'p1', 'p2')
    expect(onAssign).not.toHaveBeenCalled()
  })

  it('三选选「另立一份」→ 显式确认后才指派(教师知情选择)', async () => {
    const { onAssign } = setup()
    fireEvent.click(screen.getByText(/应用全部建议/))
    await waitFor(() => expect(screen.getByText('另立一份')).toBeTruthy())
    fireEvent.click(screen.getByText('另立一份'))
    await waitFor(() => expect(onAssign).toHaveBeenCalledTimes(1))
    expect(onAssign).toHaveBeenCalledWith('task-1', 'p2', '张三')
  })

  it('状态列「建议：张三」按钮同样先出三选,不直接指派', async () => {
    const { onAssign } = setup()
    fireEvent.click(screen.getByText('建议：张三'))
    await waitFor(() => expect(screen.getByText('并入续页')).toBeTruthy())
    expect(onAssign).not.toHaveBeenCalled()
  })

  it('无冲突建议照常直接指派(回归锚)', async () => {
    const onAssign = vi.fn(async () => true)
    const task = makeTask()
    // 李四名下无卷 → 无冲突
    task.papers = [makePaper('p3', '李四-a.jpg', null)]
    render(
      <PapersTable
        task={task}
        students={STUDENTS}
        busy={false}
        onImport={vi.fn(async () => true)}
        onAssign={onAssign}
        onRemove={vi.fn(async () => true)}
        onMerge={vi.fn(async () => true)}
      />,
    )
    fireEvent.click(screen.getByText(/应用全部建议/))
    await waitFor(() => expect(onAssign).toHaveBeenCalledWith('task-1', 'p3', '李四'))
    expect(screen.queryByText('并入续页')).toBeNull()
  })

  it('批量混合: 无冲突卷先指派,冲突卷停下来等确认', async () => {
    const onAssign = vi.fn(async () => true)
    const onMerge = vi.fn(async () => true)
    const task = makeTask()
    task.papers = [
      makePaper('p3', '李四-a.jpg', null),
      makePaper('p1', '张三-a.jpg', '张三'),
      makePaper('p2', '张三-b.jpg', null),
    ]
    render(
      <PapersTable
        task={task}
        students={STUDENTS}
        busy={false}
        onImport={vi.fn(async () => true)}
        onAssign={onAssign}
        onRemove={vi.fn(async () => true)}
        onMerge={onMerge}
      />,
    )
    fireEvent.click(screen.getByText(/应用全部建议/))
    await waitFor(() => expect(screen.getByText('并入续页')).toBeTruthy())
    expect(onAssign).toHaveBeenCalledTimes(1)
    expect(onAssign).toHaveBeenCalledWith('task-1', 'p3', '李四')
  })
})