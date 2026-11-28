// =============================================================
// batch 152 — 母版多页内容完全相同时不得撞 key(打印件缺页/重复页)
//
// 缺陷:母版页列表 key 取 `master-${url.slice(-16)}`。两页内容完全相同时
// (典型:第二页是空白页,data URL 一致;或尾段 16 字符恰好相同),
// 同父下出现重复 key —— React 复用/漏渲染子节点,打印件缺页或多出重复页,
// 而教师只会看到"打印出来有两页一样/少了一页",极难自查。
// 修:key 带上页序号(静态页序,渲染期不会重排)。
//
// 本测试用两页完全相同的 data URL 覆盖该场景;若未来 key 退回内容派生,
// 测试内的 console 违规门禁(batch152 起全局生效)会直接把这条测试判红。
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
    // 两页母版:内容完全相同(空白页场景)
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

describe('OverlayPrintDocument — 母版重复内容的 key', () => {
  it('两页内容完全相同也渲染两页(不撞 key,不吞页)', async () => {
    // 两次读取返回同一份 base64 → data URL 完全一致
    mocks.readPaperFile.mockResolvedValue(okFile)
    render(<OverlayPrintDocument task={task} views={[]} onRefresh={vi.fn(async () => {})} />)
    fireEvent.click(screen.getByRole('button', { name: /更多/ }))
    fireEvent.click(screen.getByRole('button', { name: '打印带定位点的样卷' }))

    await waitFor(() => expect(screen.getByAltText('master-1')).toBeTruthy())
    expect(screen.getByAltText('master-2')).toBeTruthy()
    expect(mocks.readPaperFile).toHaveBeenCalledTimes(2)
  })
})
