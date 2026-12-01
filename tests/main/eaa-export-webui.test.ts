import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as IPC from '../../src/shared/ipc-channels'

const handlers = new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown>>()
const mocks = vi.hoisted(() => ({
  execute: vi.fn(async () => ({ success: true, data: 'ok' })),
  getSupportedExportFormats: vi.fn(async () => ['csv', 'markdown']),
  createDownload: vi.fn(async () => ({ reference: 'download:t1' })),
  resolveDestination: vi.fn(() => 'C:/downloads/pending'),
  finalizeDownload: vi.fn(async () => ({ ticket: 't1', url: '/download?ticket=t1' })),
  cancelDownload: vi.fn(),
  resolveUploadedFile: vi.fn(async () => ({ path: 'C:/uploads/students.json', name: 'students.json', size: 2 })),
}))

vi.mock('../../src/main/ipc/handle', () => ({
  handleIpc: (channel: string, fn: (e: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn),
  isWebUiInvokeEvent: (event: unknown) => Boolean(event && typeof event === 'object' && (event as { webUi?: boolean }).webUi),
  getWebUploadsDir: () => 'C:/uploads',
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute, getSupportedExportFormats: mocks.getSupportedExportFormats },
}))
vi.mock('../../src/main/services/paths', () => ({ resolveAppDataDir: () => 'C:/app-data' }))
vi.mock('../../src/main/services/webui/downloads', () => ({
  getDownloadService: () => ({
    create: mocks.createDownload,
    resolveDestination: mocks.resolveDestination,
    finalize: mocks.finalizeDownload,
    cancel: mocks.cancelDownload,
  }),
  isDownloadReference: (value: unknown) => typeof value === 'string' && value.startsWith('download:'),
}))
vi.mock('../../src/main/services/webui/file-plane', () => ({
  isOpaqueFileId: (value: unknown) => typeof value === 'string' && value.startsWith('f_'),
  isPathWithin: () => true,
  resolveUploadedFile: mocks.resolveUploadedFile,
}))

import { registerExportHandlers } from '../../src/main/ipc/eaa/handlers-export'

const webEvent = { webUi: true, principal: 'teacher', clientId: 'client-a' }

describe('EAA export/import WebUI file plane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    registerExportHandlers({ invalidateStudentsCache: vi.fn() })
  })

  it('WebUI 排名导出写入隔离暂存并返回受控下载，不返回主机路径', async () => {
    const result = await handlers.get(IPC.IPC_EAA_EXPORT)!(webEvent, 'markdown', 'download:t1')
    expect(result).toMatchObject({ success: true, download: { url: '/download?ticket=t1' } })
    expect(result).not.toHaveProperty('path')
    expect(mocks.resolveDestination).toHaveBeenCalledWith('download:t1', 'client-a')
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'export',
      args: ['--format', 'markdown', '--output-file', expect.any(String)],
    })
    expect(mocks.finalizeDownload).toHaveBeenCalledWith('download:t1', 'client-a')
  })

  it('WebUI 未提供 saveAs 目标时自动创建下载任务', async () => {
    await handlers.get(IPC.IPC_EAA_EXPORT)!(webEvent, 'csv')
    expect(mocks.createDownload).toHaveBeenCalledWith({ filename: 'ranking.csv', ownerClientId: 'client-a' })
    expect(mocks.finalizeDownload).toHaveBeenCalled()
  })

  it('WebUI 导入只接受 opaque fileId，并在主进程解析上传路径', async () => {
    await handlers.get(IPC.IPC_EAA_IMPORT)!(webEvent, 'f_students')
    expect(mocks.resolveUploadedFile).toHaveBeenCalledWith('f_students', {
      ownerClientId: 'client-a',
      uploadsDir: 'C:/uploads',
    })
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'import',
      args: ['C:/uploads/students.json'],
      timeout: 120_000,
    })
  })

  it('桌面导出仍把教师选择的目标路径直接交给 EAA', async () => {
    await handlers.get(IPC.IPC_EAA_EXPORT)!({}, 'csv', 'C:/tmp/ranking.csv')
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'export',
      args: ['--format', 'csv', '--output-file', 'C:/tmp/ranking.csv'],
    })
    expect(mocks.createDownload).not.toHaveBeenCalled()
  })
})
