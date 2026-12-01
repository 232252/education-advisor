import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  loadPaperImageUrls: vi.fn(async () => ['data:image/jpeg;base64,xxx']),
  exportAnnotatedPdf: vi.fn(async () => ({
    success: true,
    data: { downloadId: 'd1', fileName: 'a.pdf', mimeType: 'application/pdf', bytes: 3, expiresAt: 'x', url: '/downloads/d1' },
  })),
  exportSummaryCsv: vi.fn(async () => ({
    success: true,
    data: { downloadId: 'd2', fileName: 'a.csv', mimeType: 'text/csv', bytes: 3, expiresAt: 'x', url: '/downloads/d2' },
  })),
  click: vi.fn(),
}))

vi.mock('../../../../src/renderer/pages/Grading/lib/paper-images', () => ({ loadPaperImageUrls: mocks.loadPaperImageUrls }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: { exportAnnotatedPdf: mocks.exportAnnotatedPdf, exportSummaryCsv: mocks.exportSummaryCsv } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}))

import { useGradingMarksPrint } from '../../../../src/renderer/pages/Grading/hooks/useGradingMarksPrint'

const TASK = { id: 't1', name: '期中', overlayPrint: { paperSpecId: 'b5' } } as never
const PAPER = { id: 'p1', studentName: '张三', files: [], status: 'graded', ai: { totalScore: 8, questions: [] } } as never

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(mocks.click)
})

describe('useGradingMarksPrint Host exports', () => {
  it('PDF sends task-scoped options and opens controlled ticket, never a host path', async () => {
    const { result } = renderHook(() => useGradingMarksPrint())
    await act(async () => { await result.current.printPapers(TASK, [PAPER]) })
    await act(async () => { await result.current.exportPdf({ mode: 'report', order: 'upload-asc', duplexMode: 'longEdge' }) })
    expect(mocks.exportAnnotatedPdf).toHaveBeenCalledWith('t1', expect.objectContaining({
      mode: 'report', order: 'upload-asc', duplexMode: 'longEdge', paperIds: ['p1'], paperSpecId: 'b5', fileName: expect.any(String),
    }))
    expect(mocks.exportAnnotatedPdf.mock.calls[0][1]).not.toHaveProperty('filePath')
    expect(mocks.click).toHaveBeenCalledTimes(1)
  })

  it('CSV export uses Host download task without save dialog', async () => {
    const { result } = renderHook(() => useGradingMarksPrint())
    await act(async () => { await result.current.printPapers(TASK, [PAPER]) })
    await act(async () => { await result.current.exportSummaryCsv() })
    expect(mocks.exportSummaryCsv).toHaveBeenCalledWith('t1', { fileName: expect.any(String) })
    expect(mocks.click).toHaveBeenCalledTimes(1)
  })
})
