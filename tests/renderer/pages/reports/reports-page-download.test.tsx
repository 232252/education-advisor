import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReportsPage } from '../../../../src/renderer/pages/Reports/ReportsPage'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const listMock = vi.hoisted(() => vi.fn())
const downloadMock = vi.hoisted(() => vi.fn())

beforeEach(() => {
  setWindowApi({
    reports: { list: listMock, read: vi.fn(), download: downloadMock },
    agent: { runManual: vi.fn() },
  })
})

afterEach(() => {
  clearWindowApi()
  vi.clearAllMocks()
})

const entry = {
  name: 'weekly_report.md',
  size: 1234,
  mtimeMs: 1756500000000,
  ext: '.md',
}

describe('ReportsPage download', () => {
  it('选中报告后可调用下载，成功不显示错误', async () => {
    listMock.mockResolvedValue({ success: true, entries: [entry] })
    downloadMock.mockResolvedValue({ success: true, download: { url: '/download?ticket=t1' } })
    render(<ReportsPage />)
    fireEvent.click(await screen.findByText('下载报告'))
    await waitFor(() => expect(downloadMock).toHaveBeenCalledWith('weekly_report.md'))
    expect(screen.queryByText('下载失败')).toBeNull()
  })

  it('下载失败显示原因', async () => {
    listMock.mockResolvedValue({ success: true, entries: [entry] })
    downloadMock.mockResolvedValue({ success: false, error: '下载失败' })
    render(<ReportsPage />)
    fireEvent.click(await screen.findByText('下载报告'))
    expect(await screen.findByText('下载失败')).toBeDefined()
  })
})
