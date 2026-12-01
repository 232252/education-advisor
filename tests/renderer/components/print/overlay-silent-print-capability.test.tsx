import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ listPrinters: vi.fn(), silentPrint: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    sys: { listPrinters: mocks.listPrinters },
    grading: { overlaySilentPrint: mocks.silentPrint },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def: string) => def }),
  tr: (_k: string, _v: unknown, def: string) => def,
}))
vi.mock('../../../../src/renderer/components/print/QuadEditorDialog', () => ({
  QuadEditorDialog: () => null,
}))
vi.mock('../../../../src/renderer/components/print/TemplateCalibrateDialog', () => ({
  TemplateCalibrateDialog: () => null,
}))

import { OverlayPrintDocument } from '../../../../src/renderer/components/print/OverlayPrintDocument'
import { setWebUiCapabilities, setWebUiRuntime } from '../../../../src/renderer/lib/runtime-env'

beforeEach(() => {
  vi.clearAllMocks()
  setWebUiRuntime(true)
  setWebUiCapabilities([])
  mocks.listPrinters.mockResolvedValue({ success: true, data: [] })
})
afterEach(() => {
  setWebUiRuntime(false)
  setWebUiCapabilities([])
})

describe('OverlayPrintDocument 静默打印能力', () => {
  it('远程无 native-device 时禁用按钮并说明，也不枚举打印机', () => {
    render(<OverlayPrintDocument task={{ id: 't1', papers: [], rubric: [] } as never} views={[]} onRefresh={vi.fn(async () => {})} />)
    const button = screen.getByRole('button', { name: '按顺序套打全班' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toContain('native-device')
    fireEvent.click(button)
    expect(mocks.silentPrint).not.toHaveBeenCalled()
    expect(mocks.listPrinters).not.toHaveBeenCalled()
  })

  it('桌面端行为不变，仍枚举打印机并允许静默打印', () => {
    setWebUiRuntime(false)
    render(<OverlayPrintDocument task={{ id: 't1', papers: [], rubric: [] } as never} views={[]} onRefresh={vi.fn(async () => {})} />)
    const button = screen.getByRole('button', { name: '按顺序套打全班' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    expect(mocks.listPrinters).toHaveBeenCalled()
  })
})
