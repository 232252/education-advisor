import fs from 'node:fs'
import path from 'node:path'
import * as IPC from '../../src/shared/ipc-channels'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tempDir } from './helpers/temp-dir'

const handlers = new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown>>()
const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  hasPw: vi.fn(() => true),
  createDownload: vi.fn(async () => ({
    reference: 'download:created-ticket',
    download: { ticket: 'created-ticket', url: '/download?ticket=created-ticket' },
  })),
  resolveDestination: vi.fn(() => 'C:/app-data/webui-downloads/.pending-1'),
  requireFinalize: vi.fn(),
  finalizeDownload: vi.fn(async (_reference?: string, _owner?: string, _authorize?: () => boolean) => ({
    ticket: 'ticket-1',
    url: '/download?ticket=ticket-1',
    filename: 'privacy-backup.json',
    mimeType: 'application/json; charset=utf-8',
    expiresAt: 123,
  })),
  cancelDownload: vi.fn(),
  epoch: 0,
  getEpoch: vi.fn(() => 0),
}))

vi.mock('../../src/main/ipc/handle', () => ({
  handleIpc: (channel: string, fn: (e: unknown, ...args: unknown[]) => Promise<unknown>) =>
    handlers.set(channel, fn),
  isWebUiInvokeEvent: (event: unknown) =>
    Boolean(event && typeof event === 'object' && (event as { webUi?: boolean }).webUi),
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: {
    execute: mocks.execute,
    hasPrivacyPassword: mocks.hasPw,
    getPrivacyPasswordEpoch: mocks.getEpoch,
  },
}))
vi.mock('../../src/main/services/agent/privacy-guard', () => ({
  invalidatePrivacyGuardCache: vi.fn(),
}))
vi.mock('../../src/main/services/webui/downloads', () => ({
  getDownloadService: () => ({
    create: mocks.createDownload,
    resolveDestination: mocks.resolveDestination,
    requireFinalize: mocks.requireFinalize,
    finalize: mocks.finalizeDownload,
    cancel: mocks.cancelDownload,
  }),
  isDownloadReference: (value: unknown) =>
    typeof value === 'string' && value.startsWith('download:'),
}))

import { registerPrivacyMaskingHandlers } from '../../src/main/ipc/privacy/masking-handlers'

const webEvent = { webUi: true, principal: 'teacher', clientId: 'client-a' }
const sensitiveCliResult = {
  success: true,
  data: '✅ 备份完成: C:/app-data/webui-downloads/.pending-1',
  stderr: 'secret-token C:/private/student-data.json',
  exitCode: 0,
}

function backup(event: unknown, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(IPC.IPC_PRIVACY_BACKUP)
  if (!handler) throw new Error('privacy:backup not registered')
  return handler(event, ...args)
}

describe('privacy:backup WebUI 受控下载', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.epoch = 0
    mocks.getEpoch.mockImplementation(() => mocks.epoch)
    mocks.hasPw.mockReturnValue(true)
    mocks.execute.mockResolvedValue(sensitiveCliResult)
    mocks.resolveDestination.mockReturnValue('C:/app-data/webui-downloads/.pending-1')
    mocks.finalizeDownload.mockResolvedValue({
      ticket: 'ticket-1',
      url: '/download?ticket=ticket-1',
      filename: 'privacy-backup.json',
      mimeType: 'application/json; charset=utf-8',
      expiresAt: 123,
    })
    registerPrivacyMaskingHandlers()
  })

  it('使用 saveAs ticket 的隔离暂存路径，成功仅返回 download', async () => {
    const result = await backup(webEvent, 'download:ticket-1')
    expect(result).toEqual({
      success: true,
      download: {
        ticket: 'ticket-1',
        url: '/download?ticket=ticket-1',
        filename: 'privacy-backup.json',
        mimeType: 'application/json; charset=utf-8',
        expiresAt: 123,
      },
    })
    expect(mocks.createDownload).not.toHaveBeenCalled()
    expect(mocks.resolveDestination).toHaveBeenCalledWith('download:ticket-1', 'client-a')
    expect(mocks.requireFinalize).toHaveBeenCalledWith('download:ticket-1', 'client-a')
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'privacy',
      args: ['backup', 'C:/app-data/webui-downloads/.pending-1'],
    })
    expect(mocks.finalizeDownload).toHaveBeenCalledWith('download:ticket-1', 'client-a', expect.any(Function))
    expect(mocks.cancelDownload).not.toHaveBeenCalled()
  })

  it('未提供 saveAs 目标时创建绑定 ownerClientId 的下载任务', async () => {
    const result = await backup(webEvent)
    expect(result).toMatchObject({ success: true, download: { ticket: 'ticket-1' } })
    expect(mocks.createDownload).toHaveBeenCalledWith({
      filename: 'privacy-backup.json',
      ownerClientId: 'client-a',
      autoReady: false,
    })
    expect(mocks.requireFinalize).toHaveBeenCalledWith('download:created-ticket', 'client-a')
    expect(mocks.resolveDestination).toHaveBeenCalledWith('download:created-ticket', 'client-a')
    expect(mocks.finalizeDownload).toHaveBeenCalledWith('download:created-ticket', 'client-a', expect.any(Function))
  })

  it('CLI 失败时取消并清理暂存，不泄露 CLI data/stderr/主机路径', async () => {
    mocks.execute.mockResolvedValue({
      success: false,
      data: 'secret-token C:/private/student-data.json',
      stderr: 'secret-token C:/private/student-data.json',
      exitCode: 1,
    })
    await expect(backup(webEvent, 'download:ticket-1')).resolves.toEqual({
      success: false,
      error: '隐私备份失败',
    })
    expect(mocks.cancelDownload).toHaveBeenCalledWith('download:ticket-1', 'client-a')
    expect(mocks.finalizeDownload).not.toHaveBeenCalled()
  })

  it('CLI 返回 exitCode 0 但 data 标记失败时也取消，不泄露敏感错误', async () => {
    mocks.execute.mockResolvedValue({
      success: true,
      data: '❌ secret-token C:/private/student-data.json',
      stderr: 'secret-token C:/private/student-data.json',
      exitCode: 0,
    })
    await expect(backup(webEvent, 'download:ticket-1')).resolves.toEqual({
      success: false,
      error: '隐私备份失败',
    })
    expect(mocks.cancelDownload).toHaveBeenCalledWith('download:ticket-1', 'client-a')
    expect(mocks.finalizeDownload).not.toHaveBeenCalled()
  })

  it.each([
    ['ticket 不存在或过期', new Error('download ticket not found or expired')],
    ['ticket 属于其他客户端', new Error('download ticket access denied')],
    ['ticket 已取消', new Error('download ticket not found or expired')],
    ['ticket 不可写', new Error('download ticket is not writable')],
  ])('%s：不执行 CLI，返回通用错误', async (_label, error) => {
    mocks.resolveDestination.mockImplementationOnce(() => {
      throw error
    })
    await expect(backup(webEvent, 'download:invalid-ticket')).resolves.toEqual({
      success: false,
      error: '隐私备份失败',
    })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.cancelDownload).toHaveBeenCalledWith('download:invalid-ticket', 'client-a')
    expect(mocks.finalizeDownload).not.toHaveBeenCalled()
  })

  it('CLI 执行期间锁定后取消暂存，不返回下载或敏感结果', async () => {
    mocks.execute.mockImplementationOnce(async () => {
      mocks.epoch += 1
      return sensitiveCliResult
    })
    await expect(backup(webEvent, 'download:ticket-1')).resolves.toEqual({
      success: false,
      data: '隐私引擎状态已变化，请重试',
    })
    expect(mocks.cancelDownload).toHaveBeenCalledWith('download:ticket-1', 'client-a')
    expect(mocks.finalizeDownload).not.toHaveBeenCalled()
  })

  it('finalize 期间锁定后取消已完成的下载', async () => {
    mocks.finalizeDownload.mockImplementationOnce(async (_reference, _owner, authorize) => {
      mocks.epoch += 1
      if (authorize && !authorize()) throw new Error('download authorization changed')
      return {
        ticket: 'ticket-1',
        url: '/download?ticket=ticket-1',
        filename: 'privacy-backup.json',
        mimeType: 'application/json; charset=utf-8',
        expiresAt: 123,
      }
    })
    await expect(backup(webEvent, 'download:ticket-1')).resolves.toEqual({
      success: false,
      data: '隐私引擎状态已变化，请重试',
    })
    expect(mocks.cancelDownload).toHaveBeenCalledWith('download:ticket-1', 'client-a')
  })

  it('finalize 失败时取消暂存，不返回半成品下载', async () => {
    mocks.finalizeDownload.mockRejectedValueOnce(new Error('download file unavailable'))
    await expect(backup(webEvent, 'download:ticket-1')).resolves.toEqual({
      success: false,
      error: '隐私备份失败',
    })
    expect(mocks.cancelDownload).toHaveBeenCalledWith('download:ticket-1', 'client-a')
  })

  it('拒绝把 WebUI 提供的主机绝对路径当 CLI 输出路径', async () => {
    await expect(backup(webEvent, 'C:/private/privacy-backup.json')).resolves.toEqual({
      success: false,
      error: 'WebUI privacy backup requires a download reference',
    })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.resolveDestination).not.toHaveBeenCalled()
    expect(mocks.cancelDownload).not.toHaveBeenCalled()
  })

  it('缺少 ownerClientId 时拒绝创建或使用下载 ticket', async () => {
    await expect(backup({ webUi: true }, 'download:ticket-1')).resolves.toEqual({
      success: false,
      error: 'WebUI clientId required',
    })
    expect(mocks.createDownload).not.toHaveBeenCalled()
    expect(mocks.resolveDestination).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('锁定状态下不创建下载任务、不执行 CLI', async () => {
    mocks.hasPw.mockReturnValue(false)
    await expect(backup(webEvent, 'download:ticket-1')).resolves.toMatchObject({
      success: false,
      data: expect.stringContaining('隐私引擎已锁定'),
    })
    expect(mocks.createDownload).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('桌面备份先写同目录临时文件，状态未变才提交到目标路径', async () => {
    const dir = tempDir('privacy-desktop-backup-')
    const destination = path.join(dir, 'privacy-backup.json')
    mocks.execute.mockImplementationOnce(async (_command: { args: string[] }) => {
      const tempPath = _command.args[1]
      fs.writeFileSync(tempPath, 'encrypted-backup')
      return {
        success: true,
        data: `✅ 备份完成: ${tempPath}`,
        stderr: `secret-token ${tempPath}`,
        exitCode: 0,
      }
    })
    const result = (await backup({}, destination)) as {
      success: boolean
      data: string
      stderr: string
    }
    expect(result.success).toBe(true)
    expect(fs.readFileSync(destination, 'utf8')).toBe('encrypted-backup')
    expect(result.data).toContain(destination)
    expect(result.stderr).toContain(destination)
    expect(result.data).not.toContain('.tmp')
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'privacy',
      args: ['backup', expect.stringMatching(/\.tmp$/)],
    })
    expect(mocks.createDownload).not.toHaveBeenCalled()
    expect(mocks.resolveDestination).not.toHaveBeenCalled()
    expect(mocks.finalizeDownload).not.toHaveBeenCalled()
  })

  it('桌面备份锁定后删除临时文件且不提交目标路径', async () => {
    const dir = tempDir('privacy-desktop-backup-lock-')
    const destination = path.join(dir, 'privacy-backup.json')
    let tempPath = ''
    mocks.execute.mockImplementationOnce(async (_command: { args: string[] }) => {
      tempPath = _command.args[1]
      fs.writeFileSync(tempPath, 'encrypted-backup')
      mocks.epoch += 1
      return { success: true, data: '✅ 备份完成', stderr: '', exitCode: 0 }
    })
    await expect(backup({}, destination)).resolves.toMatchObject({
      success: false,
      data: '隐私引擎状态已变化，请重试',
    })
    expect(tempPath).not.toBe('')
    expect(fs.existsSync(tempPath)).toBe(false)
    expect(fs.existsSync(destination)).toBe(false)
  })

  it('桌面备份 CLI 失败或提交失败时清理临时文件', async () => {
    const dir = tempDir('privacy-desktop-backup-failure-')
    const destination = path.join(dir, 'privacy-backup.json')
    let tempPath = ''
    mocks.execute.mockImplementationOnce(async (_command: { args: string[] }) => {
      tempPath = _command.args[1]
      fs.writeFileSync(tempPath, 'encrypted-backup')
      return { success: false, data: '❌ 备份失败', stderr: '', exitCode: 0 }
    })
    await expect(backup({}, destination)).resolves.toMatchObject({ success: false })
    expect(fs.existsSync(tempPath)).toBe(false)
    expect(fs.existsSync(destination)).toBe(false)

    const directoryDestination = path.join(dir, 'target-dir')
    fs.mkdirSync(directoryDestination)
    mocks.execute.mockImplementationOnce(async (_command: { args: string[] }) => {
      tempPath = _command.args[1]
      fs.writeFileSync(tempPath, 'encrypted-backup')
      return { success: true, data: '✅ 备份完成', stderr: '', exitCode: 0 }
    })
    await expect(backup({}, directoryDestination)).rejects.toThrow()
    expect(fs.existsSync(tempPath)).toBe(false)
  })
})
