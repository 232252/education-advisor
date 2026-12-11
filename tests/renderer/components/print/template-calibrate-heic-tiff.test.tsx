// =============================================================
// TemplateCalibrateDialog — 选样卷的框认 iPhone 原图 (HEIC) / 扫描件 (TIFF) (ADR 0026 第 6 条)
// 缺陷形态: 「套打母版标定」的「选择样卷图片」框里没有这两种, 用手机拍的样卷、扫描仪出的样卷选不到。
// 契约: 选样卷的框与试卷导入是同一份清单 (heic / heif / tif / tiff), 再加 pdf; 选出来的 HEIC 原样交给主进程
// (转码在那边做, template-input-pages)。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CONVERTIBLE_IMAGE_EXTENSIONS, PAPER_IMAGE_EXTENSIONS } from '../../../../src/shared/image-formats'

const mocks = vi.hoisted(() => ({ calibrateOverlayTemplate: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFileRefs: vi.fn(), pickFolder: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: { calibrateOverlayTemplate: mocks.calibrateOverlayTemplate } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: mocks.toastSuccess, warning: vi.fn(), info: vi.fn() },
}))

import { pickFileRefs } from '../../../../src/renderer/lib/dialog'
import { TemplateCalibrateDialog } from '../../../../src/renderer/components/print/TemplateCalibrateDialog'

const pickFileRefsMock = vi.mocked(pickFileRefs)
const RESULT = { success: true, data: { result: { located: 3, missing: [], pages: 1, quadsOk: 1 } } }

function setup() {
  render(<TemplateCalibrateDialog taskId="task-1" onClose={vi.fn()} onDone={vi.fn()} />)
}

describe('TemplateCalibrateDialog — 选样卷的框认 HEIC / TIFF', () => {
  beforeEach(() => {
    pickFileRefsMock.mockReset()
    mocks.calibrateOverlayTemplate.mockReset()
    mocks.toastSuccess.mockReset()
    mocks.calibrateOverlayTemplate.mockResolvedValue(RESULT)
  })

  it('选样卷的框: 与试卷导入是同一份清单, 再加 pdf', async () => {
    pickFileRefsMock.mockResolvedValue([])
    setup()
    fireEvent.click(screen.getByText('选择样卷图片'))
    await waitFor(() => expect(pickFileRefsMock).toHaveBeenCalledTimes(1))
    expect(pickFileRefsMock.mock.calls[0]?.[0].filters?.[0]?.extensions).toEqual([
      ...PAPER_IMAGE_EXTENSIONS,
      ...CONVERTIBLE_IMAGE_EXTENSIONS,
      'pdf',
    ])
  })

  it('选出来的 HEIC 样卷原样交给主进程 (转码在那边做)', async () => {
    pickFileRefsMock.mockResolvedValue([{ name: '答案卷.heic', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' }])
    setup()
    fireEvent.click(screen.getByText('选择样卷图片'))
    await waitFor(() => expect(screen.getByText('1 张已选')).toBeTruthy())
    fireEvent.click(screen.getByText('开始标定'))
    await waitFor(() => expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledTimes(1))
    expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledWith('task-1', [
      { name: '答案卷.heic', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
    ])
  })
})
