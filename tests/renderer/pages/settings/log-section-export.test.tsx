import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), exportWithDialog: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    log: { ...mocks, filter: vi.fn(), search: vi.fn(), clear: vi.fn() },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { LogSection } from '../../../../src/renderer/pages/Settings/sections/LogSection'
import { setWebUiRuntime } from '../../../../src/renderer/lib/runtime-env'
import { toast } from '../../../../src/renderer/stores/toastStore'

async function selectFirstLog() {
  render(
    <MemoryRouter>
      <LogSection />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByText('日志查看'))
  fireEvent.click(screen.getByText('刷新列表'))
  fireEvent.click(await screen.findByText(/2026-01-01/))
  await waitFor(() => expect(screen.getByText('log body')).toBeTruthy())
}

beforeEach(() => {
  vi.clearAllMocks()
  setWebUiRuntime(false)
  mocks.list.mockResolvedValue([
    { stream: 'main', date: '2026-01-01', name: 'A.log', sizeBytes: 10 },
  ])
  mocks.read.mockResolvedValue('log body')
})
afterEach(() => setWebUiRuntime(false))

describe('LogSection 导出提示', () => {
  it('Web 下载无 path 时提示已开始，不显示 undefined', async () => {
    setWebUiRuntime(true)
    mocks.exportWithDialog.mockResolvedValue({ success: true, canceled: false, bytes: 12 })
    await selectFirstLog()
    fireEvent.click(screen.getByRole('button', { name: '导出' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('日志下载已开始'))
    expect(vi.mocked(toast.success).mock.calls[0]?.[0]).not.toContain('undefined')
  })

  it('桌面端仍显示导出路径与字节数', async () => {
    mocks.exportWithDialog.mockResolvedValue({
      success: true,
      canceled: false,
      bytes: 12,
      path: 'C:\\logs\\A.log',
    })
    await selectFirstLog()
    fireEvent.click(screen.getByRole('button', { name: '导出' }))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('已导出 12 字节到 C:\\logs\\A.log'),
    )
  })
})
