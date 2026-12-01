import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as IPC from '../../src/shared/ipc-channels'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
const mocks = vi.hoisted(() => ({
  resolveReportPath: vi.fn(() => 'C:/reports/weekly.md'),
  getAgentOutputsDir: vi.fn(() => 'C:/reports'),
  createForFile: vi.fn(async () => ({ ticket: 't1', url: '/download?ticket=t1' })),
  showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: 'C:/saved/weekly.md' })),
  copyFile: vi.fn(async () => {}),
}))

vi.mock('electron', () => ({ dialog: { showSaveDialog: mocks.showSaveDialog } }))
vi.mock('node:fs/promises', () => ({ copyFile: mocks.copyFile }))
vi.mock('../../src/main/ipc/handle', () => ({
  handleIpc: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) =>
    handlers.set(channel, handler),
  isWebUiInvokeEvent: (event: unknown) => Boolean(event && typeof event === 'object' && (event as { webUi?: boolean }).webUi),
}))
vi.mock('../../src/main/services/reports-service', () => ({
  resolveReportPath: mocks.resolveReportPath,
  getAgentOutputsDir: mocks.getAgentOutputsDir,
  listReports: vi.fn(),
  readReport: vi.fn(),
}))
vi.mock('../../src/main/services/webui/downloads', () => ({
  getDownloadService: () => ({ createForFile: mocks.createForFile }),
}))

import { registerReportsHandlers } from '../../src/main/ipc/reports-handlers'

const webEvent = { webUi: true, clientId: 'client-a' }
const window = { isDestroyed: () => false }

describe('report download RPC', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    registerReportsHandlers(window as never)
  })

  it('WebUI 返回绑定 owner 的受控下载，不返回主机路径', async () => {
    const result = await handlers.get(IPC.IPC_REPORTS_DOWNLOAD)!(webEvent, 'weekly.md')
    expect(result).toMatchObject({ success: true, download: { url: '/download?ticket=t1' } })
    expect(result).not.toHaveProperty('path')
    expect(mocks.createForFile).toHaveBeenCalledWith({
      absolutePath: 'C:/reports/weekly.md',
      rootDir: 'C:/reports',
      filename: 'weekly.md',
      ownerClientId: 'client-a',
    })
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()
  })

  it('WebUI 缺少 owner 时拒绝，且不创建下载', async () => {
    expect(await handlers.get(IPC.IPC_REPORTS_DOWNLOAD)!({ webUi: true }, 'weekly.md')).toMatchObject({
      success: false,
      error: expect.stringContaining('clientId'),
    })
    expect(mocks.createForFile).not.toHaveBeenCalled()
  })

  it('桌面使用保存对话框并复制报告', async () => {
    expect(await handlers.get(IPC.IPC_REPORTS_DOWNLOAD)!({}, 'weekly.md')).toEqual({
      success: true,
      path: 'C:/saved/weekly.md',
    })
    expect(mocks.showSaveDialog).toHaveBeenCalled()
    expect(mocks.copyFile).toHaveBeenCalledWith('C:/reports/weekly.md', 'C:/saved/weekly.md')
  })

  it('桌面取消不复制文件', async () => {
    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: true } as never)
    expect(await handlers.get(IPC.IPC_REPORTS_DOWNLOAD)!({}, 'weekly.md')).toMatchObject({
      success: false,
      canceled: true,
    })
    expect(mocks.copyFile).not.toHaveBeenCalled()
  })

  it('非法文件名在创建下载或弹框前被拒绝', async () => {
    expect(await handlers.get(IPC.IPC_REPORTS_DOWNLOAD)!(webEvent, '../secret.md')).toMatchObject({
      success: false,
      error: '非法文件名',
    })
    expect(mocks.createForFile).not.toHaveBeenCalled()
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()
  })
})
