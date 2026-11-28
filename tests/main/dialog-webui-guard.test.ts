// batch 125 — workspace/log 导出对话框缺 WebUI 守卫
// sys-handlers 已确立"WebUI 不能弹主机对话框"契约,workspace:save-as 与
// log:export-dialog 直接 showSaveDialog 无 isWebUiInvokeEvent 检查,
// 局域网手机用户可触发教师主机模态框阻塞 UI。

import { fileTmpDir } from './helpers/temp-dir'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  showSaveDialog: vi.fn(),
  exportLog: vi.fn(async () => 10),
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown>>(),
}))

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({ extra: { dialog: { showSaveDialog: mocks.showSaveDialog } } }),
)
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
  listLogFiles: vi.fn(async () => []),
  readLogTail: vi.fn(async () => []),
  clearAllLogs: vi.fn(async () => {}),
  readLogTailByLevel: vi.fn(async () => []),
  searchLog: vi.fn(async () => []),
  exportLog: mocks.exportLog,
  logRenderer: vi.fn(),
}))
vi.mock('../../src/main/ipc/handle', () => ({
  handleIpc: (channel: string, fn: (e: unknown, ...args: unknown[]) => Promise<unknown>) => {
    mocks.handlers.set(channel, fn)
  },
  registerSendHandler: vi.fn(),
  isWebUiInvokeEvent: (e: unknown) =>
    Boolean(e && typeof e === 'object' && (e as { webUi?: boolean }).webUi),
  createWebInvokeEvent: (send: () => void) => ({ webUi: true, sender: { send } }),
}))
vi.mock('../../src/main/services/workspace-files', () => ({
  listSessionFiles: vi.fn(async () => []),
  resolveSessionFile: vi.fn(async () => '/tmp/session/file.md'),
}))
vi.mock('../../src/main/services/paths', () => ({
  resolveAppDataDir: () => fileTmpDir(),
}))

import { createWebInvokeEvent } from '../../src/main/ipc/handle'
import { registerLogHandlers } from '../../src/main/ipc/log-handlers'
import { registerWorkspaceHandlers } from '../../src/main/ipc/workspace-handlers'
import * as IPC from '../../src/shared/ipc-channels'

const fakeWin = { isDestroyed: () => false } as never

describe('对话框 — WebUI 调用不得弹主机对话框', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerLogHandlers()
    registerWorkspaceHandlers(fakeWin)
    mocks.showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' })
  })

  it('log:export-dialog Web 调用返回 canceled 不弹框(缺陷形态: 弹主机框)', async () => {
    const h = mocks.handlers.get(IPC.IPC_LOG_EXPORT_DIALOG)!
    const r = (await h(createWebInvokeEvent(() => {}), 'x.log')) as { canceled: boolean }
    expect(r.canceled).toBe(true)
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()
  })

  it('workspace:save-as Web 调用返回 canceled 不弹框', async () => {
    const h = mocks.handlers.get(IPC.IPC_WORKSPACE_SAVE_AS)!
    const r = (await h(createWebInvokeEvent(() => {}), 's1', 'file.md')) as {
      success: boolean
      canceled?: boolean
    }
    expect(r.canceled).toBe(true)
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()
  })

  it('桌面调用照常弹框(回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_LOG_EXPORT_DIALOG)!
    await h({} as never, 'x.log')
    expect(mocks.showSaveDialog).toHaveBeenCalledTimes(1)
  })
})