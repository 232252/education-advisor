// =============================================================
// PapersTable — 「导入试卷」交给主进程的文件引用
// 契约(#69 起桌面主窗口也走 Web 桥, 主线回归就在这里):
//   - 网页版(手机与桌面主窗口)选出来的是上传得到的不透明 fileId, 必须以 { fileId, name } 送出;
//     以前当路径送({ path: fileId }), 主进程一律拒掉:「Web 上传文件必须提供非空 fileId」,
//     桌面上手动导入试卷整条路是断的。
//   - 桌面(不走桥)照旧是 { path }, 连同文件名一起送。
//   - 同名多页归成一份按原文件名算, 两种形态同一套规则。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingTask } from '../../../../src/shared/types'

vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFileRefs: vi.fn(), pickFolder: vi.fn() }))

import { pickFileRefs } from '../../../../src/renderer/lib/dialog'
import { PapersTable } from '../../../../src/renderer/pages/Grading/components/PapersTable'

const task = {
  id: 'task-1',
  name: '第一单元测验',
  semester: '2026-1',
  status: 'draft',
  rubric: [],
  papers: [],
  createdAt: '2026-11-16T00:00:00.000Z',
  updatedAt: '2026-11-16T00:00:00.000Z',
} as unknown as GradingTask

function setup() {
  const onImport = vi.fn(async () => true)
  render(
    <PapersTable
      task={task}
      students={[]}
      busy={false}
      onImport={onImport}
      onAssign={vi.fn(async () => true)}
      onRemove={vi.fn(async () => true)}
    />,
  )
  return { onImport }
}

const pickFileRefsMock = vi.mocked(pickFileRefs)

describe('PapersTable — 导入试卷交给主进程的文件引用', () => {
  beforeEach(() => pickFileRefsMock.mockReset())

  it('网页版(手机与桌面主窗口): 上传得到的 fileId 以 { fileId, name } 送出, 按原文件名归组, 不冒充路径', async () => {
    const { onImport } = setup()
    pickFileRefsMock.mockResolvedValue([
      { name: '张三_1.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: '李四.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
      { name: '张三_2.jpg', fileId: 'f_cccccccccccccccccccc' },
    ])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    expect(onImport).toHaveBeenCalledWith('task-1', [
      {
        files: [
          { name: '张三_1.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
          { name: '张三_2.jpg', fileId: 'f_cccccccccccccccccccc' },
        ],
      },
      { files: [{ name: '李四.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' }] },
    ])
  })

  it('桌面(不走桥): 路径连同文件名一起送出', async () => {
    const { onImport } = setup()
    pickFileRefsMock.mockResolvedValue([
      { name: '张三_1.jpg', path: 'C:/扫描/张三_1.jpg' },
      { name: '张三_2.jpg', path: 'C:/扫描/张三_2.jpg' },
    ])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    expect(onImport).toHaveBeenCalledWith('task-1', [
      { files: [{ name: '张三_1.jpg', path: 'C:/扫描/张三_1.jpg' }, { name: '张三_2.jpg', path: 'C:/扫描/张三_2.jpg' }] },
    ])
  })

  it('「导入为同一份」: 选中的文件全部并成一批, 同样原样带 fileId', async () => {
    const { onImport } = setup()
    pickFileRefsMock.mockResolvedValue([
      { name: 'a.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: 'b.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
    ])
    fireEvent.click(screen.getByText('导入为同一份'))
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    expect(onImport).toHaveBeenCalledWith('task-1', [
      { files: [{ name: 'a.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' }, { name: 'b.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' }] },
    ])
  })

  it('取消选择: 两个导入入口都不调导入', async () => {
    const { onImport } = setup()
    pickFileRefsMock.mockResolvedValue([])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => expect(pickFileRefsMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByText('导入为同一份'))
    await waitFor(() => expect(pickFileRefsMock).toHaveBeenCalledTimes(2))
    expect(onImport).not.toHaveBeenCalled()
  })
})
