// =============================================================
// batch 107 — 套打设置保存假成功闩死
// saveOverlayPrint 失败回 {success:false} 信封不抛,原 .then 无条件
// 更新 savedRef → decideOverlaySave 认为已存,后续变更永不再触发,
// 校准/打印机静默丢失。契约: 失败不标已存,再次变更仍重试保存。
// =============================================================

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  overlayPrint: { paperSpecId: 'a4', calibration: { dxMm: 0, dyMm: 0, scalePct: 100 } },
} as never

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  mocks.listPrinters.mockResolvedValue({ success: true, data: [] })
  mocks.detectQuads.mockResolvedValue({ success: true, data: { results: [] } })
  mocks.readPaperFile.mockResolvedValue({ success: true, data: { mime: 'image/jpeg', base64: 'QUJD' } })
})
afterEach(() => {
  vi.useRealTimers()
})

async function flushSave() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600)
  })
}

describe('OverlayPrintDocument — 保存失败可重试', () => {
  it('首次保存失败后再次微调仍触发保存(缺陷形态: savedRef 闩死)', async () => {
    mocks.saveOverlayPrint.mockResolvedValue({ success: false, error: 'db busy' })
    render(<OverlayPrintDocument task={task} views={[]} onRefresh={vi.fn(async () => {})} />)
    // 打开微调对位面板
    fireEvent.click(screen.getByRole('button', { name: '微调对位' }))
    // 微调 dx +1 → 触发保存(失败)
    const plusButtons = screen.getAllByRole('button', { name: '+' })
    fireEvent.click(plusButtons[0])
    await flushSave()
    expect(mocks.saveOverlayPrint).toHaveBeenCalledTimes(1)

    // 再次微调 dx +1 → 失败未标已存,应再次保存
    fireEvent.click(plusButtons[0])
    await flushSave()
    expect(mocks.saveOverlayPrint).toHaveBeenCalledTimes(2)
  })

  it('保存成功后同值不再重复保存(回归锚)', async () => {
    mocks.saveOverlayPrint.mockResolvedValue({ success: true })
    render(<OverlayPrintDocument task={task} views={[]} onRefresh={vi.fn(async () => {})} />)
    fireEvent.click(screen.getByRole('button', { name: '微调对位' }))
    const plusButtons = screen.getAllByRole('button', { name: '+' })
    fireEvent.click(plusButtons[0])
    await flushSave()
    expect(mocks.saveOverlayPrint).toHaveBeenCalledTimes(1)
    // 无变更再推进时间 → 不重复保存
    await flushSave()
    expect(mocks.saveOverlayPrint).toHaveBeenCalledTimes(1)
  })
})
