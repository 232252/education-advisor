// =============================================================
// batch 142 — 母版部分页读失败后永久闩死(batch79 只修全失败半边)
// 缺陷: loadMaster 入口 `masterUrls.length>0` 即早退,部分成功的真子集
// 也算"已加载" → 缺页永不重试且无告警,教师打出缺页母版,复印后该页
// 学生卷全部失去模板定位。契约: ①部分失败须告警;②再次进入母版视图
// 重新读取补齐;③全成功不重复读(回归锚)。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  readPaperFile: vi.fn(),
  listPrinters: vi.fn(),
  detectQuads: vi.fn(),
  saveOverlayPrint: vi.fn(),
}))
const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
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
vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: toastMocks }))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def: string) => def }),
  tr: (_k: string, _v: unknown, def?: string) => def ?? _k,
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
    files: [{ storedName: 'p1.jpg' }, { storedName: 'p2.jpg' }],
  },
} as never

const okFile = { success: true, data: { mime: 'image/jpeg', base64: 'QUJD' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listPrinters.mockResolvedValue({ success: true, data: [] })
  mocks.detectQuads.mockResolvedValue({ success: true, data: { results: [] } })
  mocks.saveOverlayPrint.mockResolvedValue({ success: true })
})

describe('OverlayPrintDocument — 母版部分失败可重试', () => {
  it('一页失败一页成功: 告警且再次进入重试补齐', async () => {
    // 首轮: p1 成功 p2 失败;重试轮: 全部成功
    mocks.readPaperFile
      .mockResolvedValueOnce(okFile)
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValue(okFile)
    render(<OverlayPrintDocument task={task} views={[]} onRefresh={vi.fn(async () => {})} />)
    fireEvent.click(screen.getByRole('button', { name: /更多/ }))
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))
    await waitFor(() => expect(mocks.readPaperFile).toHaveBeenCalledTimes(2))
    // 部分失败须有告警(缺页母版不可静默打印)
    expect(toastMocks.warning.mock.calls.length + toastMocks.error.mock.calls.length).toBeGreaterThan(0)

    // 返回预览再进母版 → 必须重试(缺陷形态: length>0 早退永不重试)
    fireEvent.click(screen.getByRole('button', { name: '返回套打预览' }))
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))
    await waitFor(() => expect(mocks.readPaperFile).toHaveBeenCalledTimes(4))
    await waitFor(() => expect(screen.getByAltText('master-2')).toBeTruthy())
  })

  it('全成功不重复读取(回归锚)', async () => {
    mocks.readPaperFile.mockResolvedValue(okFile)
    render(<OverlayPrintDocument task={task} views={[]} onRefresh={vi.fn(async () => {})} />)
    fireEvent.click(screen.getByRole('button', { name: /更多/ }))
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))
    await waitFor(() => expect(screen.getByAltText('master-2')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '返回套打预览' }))
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))
    await waitFor(() => expect(mocks.readPaperFile).toHaveBeenCalledTimes(2))
  })
})