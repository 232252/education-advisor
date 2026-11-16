// =============================================================
// batch 79 — 印制版母版加载全失败不得闩死(可重试)
// 缺陷: loadMaster 入口 `if (masterUrls) return`,空数组 [] 为真值;
// 全部页读失败时 setMasterUrls([]) → 永久闩死,教师再点「打印样卷」
// 不重试,母版区永远空白,只能重启工作台。
// 契约: 空结果不算已加载,再次进入母版视图须重新读取。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  readPaperFile: vi.fn(),
  listPrinters: vi.fn(),
  detectQuads: vi.fn(),
  saveOverlayPrint: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    sys: { listPrinters: mocks.listPrinters },
    grading: {
      readPaperFile: mocks.readPaperFile,
      detectQuads: mocks.detectQuads,
      saveOverlayPrint: mocks.saveOverlayPrint,
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def: string) => def }),
  tr: (_k: string, _v: unknown, def: string) => def,
}))
vi.mock('../../../../src/renderer/components/Button', () => ({
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}))
vi.mock('../../../../src/renderer/components/print/QuadEditorDialog', () => ({
  QuadEditorDialog: () => null,
}))
vi.mock('../../../../src/renderer/components/print/TemplateCalibrateDialog', () => ({
  TemplateCalibrateDialog: () => null,
}))

import { OverlayPrintDocument } from '../../../../src/renderer/components/print/OverlayPrintDocument'

const task = {
  id: 't1',
  papers: [],
  rubric: [],
  overlayTemplate: {
    boxes: { 'q-1': {} },
    quads: [{ x: 0, y: 0, w: 1, h: 1 }],
    files: [{ storedName: 'p1.jpg' }],
  },
} as never

const okFile = { success: true, data: { mime: 'image/jpeg', base64: 'QUJD' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listPrinters.mockResolvedValue({ success: true, data: [] })
  mocks.detectQuads.mockResolvedValue({ success: true, data: { results: [] } })
  mocks.saveOverlayPrint.mockResolvedValue({ success: true })
})

describe('OverlayPrintDocument — 母版加载可重试', () => {
  it('首次全失败后再次进入母版视图须重新读取(不闩死)', async () => {
    // 第一次读失败,第二次读成功
    mocks.readPaperFile.mockResolvedValueOnce({ success: false }).mockResolvedValue(okFile)
    render(<OverlayPrintDocument task={task} views={[]} onRefresh={vi.fn(async () => {})} />)
    fireEvent.click(screen.getByRole('button', { name: /更多/ }))

    // 进入母版 → 首次加载(全失败)
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))
    await waitFor(() => expect(mocks.readPaperFile).toHaveBeenCalledTimes(1))
    // 全失败 → 母版区空白,无 img
    expect(screen.queryByAltText('master-1')).toBeNull()

    // 返回套打预览,再进母版 → 应重试
    fireEvent.click(screen.getByRole('button', { name: '返回套打预览' }))
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))
    await waitFor(() => expect(mocks.readPaperFile).toHaveBeenCalledTimes(2))
    // 重试成功 → 母版页渲染
    await waitFor(() => expect(screen.getByAltText('master-1')).toBeTruthy())
  })

  it('首次成功即渲染母版页,不重复读取(回归锚)', async () => {
    mocks.readPaperFile.mockResolvedValue(okFile)
    render(<OverlayPrintDocument task={task} views={[]} onRefresh={vi.fn(async () => {})} />)
    fireEvent.click(screen.getByRole('button', { name: /更多/ }))
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))
    await waitFor(() => expect(screen.getByAltText('master-1')).toBeTruthy())
    expect(mocks.readPaperFile).toHaveBeenCalledTimes(1)
  })
})