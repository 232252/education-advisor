// =============================================================
// PapersTable — 选 iPhone 原图 (HEIC) / 扫描件 (TIFF) 导入 (ADR 0026 第 6、8 条)
// 缺陷形态: 选择文件的框里没有这两种, 硬选也导不进; 导入要多等一会儿 (每张先转成图片), 界面上看不出来。
// 契约: 选择文件的框与主进程的白名单是同一份清单; 选的文件里有要转码的, 导入中的按钮写明
// 「照片要先转成图片, 每张一两秒」; 按原文件名归组的规则与 jpg 相同。
// =============================================================

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PAPER_IMPORT_EXTENSIONS } from '../../../../src/shared/image-formats'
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

const pickFileRefsMock = vi.mocked(pickFileRefs)
const CONVERTING_TEXT = '导入中：照片要先转成图片，每张一两秒…'
const PLAIN_IMPORTING_TEXT = '导入中…'

/** 导入一直挂着不返回, 好看导入中的那句话; 返回值里的 finish 让它结束 */
function setupPending() {
  let finish = (): void => {}
  const onImport = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = () => resolve(true)
      }),
  )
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
  return { onImport, finish: () => finish() }
}

describe('PapersTable — HEIC / TIFF 导入', () => {
  beforeEach(() => pickFileRefsMock.mockReset())

  it('选择文件的框与主进程的白名单是同一份清单 (含 heic / heif / tif / tiff)', async () => {
    setupPending()
    pickFileRefsMock.mockResolvedValue([])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => expect(pickFileRefsMock).toHaveBeenCalledTimes(1))
    expect(pickFileRefsMock.mock.calls[0]?.[0].filters?.[0]?.extensions).toEqual([
      ...PAPER_IMPORT_EXTENSIONS,
    ])
    expect([...PAPER_IMPORT_EXTENSIONS]).toEqual(
      expect.arrayContaining(['heic', 'heif', 'tif', 'tiff', 'pdf', 'zip']),
    )
  })

  it('选的文件里有 iPhone 原图: 导入中的按钮说明照片要先转成图片', async () => {
    const { onImport, finish } = setupPending()
    pickFileRefsMock.mockResolvedValue([{ name: 'IMG_5878.HEIC', path: 'C:/照片/IMG_5878.HEIC' }])
    fireEvent.click(screen.getByText('导入试卷'))
    // 按钮上的字要和「导入开始了」一起等: 替身被调用之后界面才刷新, 慢调度器下分开等会拿着旧界面断言
    await waitFor(() => {
      expect(onImport).toHaveBeenCalledTimes(1)
      expect(screen.getByText(CONVERTING_TEXT)).toBeTruthy()
    })
    expect(screen.queryByText(PLAIN_IMPORTING_TEXT)).toBeNull()
    await act(async () => {
      finish()
    })
    await waitFor(() => expect(screen.getByText('导入试卷')).toBeTruthy())
    expect(screen.queryByText(CONVERTING_TEXT)).toBeNull()
  })

  it('混着选 (jpg + 扫描件 tif): 同样说明要转码', async () => {
    const { onImport } = setupPending()
    pickFileRefsMock.mockResolvedValue([
      { name: 'a.jpg', path: 'C:/扫描/a.jpg' },
      { name: 'b.TIF', path: 'C:/扫描/b.TIF' },
    ])
    fireEvent.click(screen.getByText('导入为同一份'))
    await waitFor(() => {
      expect(onImport).toHaveBeenCalledTimes(1)
      expect(screen.getByText(CONVERTING_TEXT)).toBeTruthy()
    })
  })

  it('只选普通图片 / PDF: 还是原来那句「导入中…」', async () => {
    const { onImport } = setupPending()
    pickFileRefsMock.mockResolvedValue([
      { name: 'a.jpg', path: 'C:/扫描/a.jpg' },
      { name: 'b.pdf', path: 'C:/扫描/b.pdf' },
    ])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => {
      expect(onImport).toHaveBeenCalledTimes(1)
      expect(screen.getByText(PLAIN_IMPORTING_TEXT)).toBeTruthy()
    })
    expect(screen.queryByText(CONVERTING_TEXT)).toBeNull()
  })

  it('上一次导的是照片、这一次只有普通图片: 回到原来那句「导入中…」, 不一直写着要转码', async () => {
    const { onImport, finish } = setupPending()
    pickFileRefsMock.mockResolvedValueOnce([{ name: 'IMG_5878.HEIC', path: 'C:/照片/IMG_5878.HEIC' }])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => {
      expect(onImport).toHaveBeenCalledTimes(1)
      expect(screen.getByText(CONVERTING_TEXT)).toBeTruthy()
    })
    await act(async () => {
      finish()
    })
    await waitFor(() => expect(screen.getByText('导入试卷')).toBeTruthy())
    pickFileRefsMock.mockResolvedValueOnce([{ name: 'a.jpg', path: 'C:/扫描/a.jpg' }])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => {
      expect(onImport).toHaveBeenCalledTimes(2)
      expect(screen.getByText(PLAIN_IMPORTING_TEXT)).toBeTruthy()
    })
    expect(screen.queryByText(CONVERTING_TEXT)).toBeNull()
    await act(async () => {
      finish()
    })
  })

  it('归组按原文件名算, 与 jpg 同一套规则: 张三-1.heic 与 张三-2.HEIC 是同一份', async () => {
    const { onImport, finish } = setupPending()
    pickFileRefsMock.mockResolvedValue([
      { name: '张三-1.heic', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: '李四.HEIC', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
      { name: '张三-2.HEIC', fileId: 'f_cccccccccccccccccccc' },
    ])
    fireEvent.click(screen.getByText('导入试卷'))
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    expect(onImport).toHaveBeenCalledWith('task-1', [
      {
        files: [
          { name: '张三-1.heic', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
          { name: '张三-2.HEIC', fileId: 'f_cccccccccccccccccccc' },
        ],
      },
      { files: [{ name: '李四.HEIC', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' }] },
    ])
    await act(async () => {
      finish()
    })
  })
})
