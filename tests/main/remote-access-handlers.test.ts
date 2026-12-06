import * as IPC from '@shared/ipc-channels'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ipcHandle: vi.fn(),
  getStatus: vi.fn(),
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  pair: vi.fn(),
  revoke: vi.fn(async () => {}),
  login: vi.fn(async () => {}),
  logout: vi.fn(async () => {}),
  keyCreate: vi.fn(async () => {}),
  keyShow: vi.fn(),
  keyRevoke: vi.fn(async () => {}),
}))

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: mocks.ipcHandle, on: vi.fn() } },
  }),
)
vi.mock('../../src/main/services/remote-access', () => ({
  remoteAccessService: {
    getStatus: mocks.getStatus,
    start: mocks.start,
    stop: mocks.stop,
    pair: mocks.pair,
    revoke: mocks.revoke,
    login: mocks.login,
    logout: mocks.logout,
    keyCreate: mocks.keyCreate,
    keyShow: mocks.keyShow,
    keyRevoke: mocks.keyRevoke,
  },
}))

import { registerRemoteAccessHandlers } from '../../src/main/ipc/remote-access-handlers'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>

function handlerFor(channel: string): Handler {
  const call = mocks.ipcHandle.mock.calls.find(([name]) => name === channel)
  if (!call) throw new Error(`handler not registered: ${channel}`)
  return call[1] as Handler
}

beforeEach(() => {
  vi.clearAllMocks()
  registerRemoteAccessHandlers()
})

describe('remote access IPC handlers', () => {
  it('status 无参返回 RemoteAccessStatus', async () => {
    const status = { enabled: false, state: 'disabled' }
    mocks.getStatus.mockReturnValue(status)
    await expect(handlerFor(IPC.IPC_REMOTE_ACCESS_STATUS)({})).resolves.toEqual(status)
    expect(mocks.getStatus).toHaveBeenCalledWith()
  })

  it('start/stop/revoke 无参调用服务，pair 无参返回最新状态', async () => {
    const payload = { v: 1, code: 'one-time' }
    const status = { enabled: true, state: 'pairing', pairing: payload }
    mocks.getStatus.mockReturnValue(status)
    mocks.pair.mockResolvedValue(payload)
    await handlerFor(IPC.IPC_REMOTE_ACCESS_START)({})
    await handlerFor(IPC.IPC_REMOTE_ACCESS_STOP)({})
    await expect(handlerFor(IPC.IPC_REMOTE_ACCESS_PAIR)({})).resolves.toEqual(status)
    await handlerFor(IPC.IPC_REMOTE_ACCESS_REVOKE)({})
    expect(mocks.start).toHaveBeenCalledWith()
    expect(mocks.stop).toHaveBeenCalledWith()
    expect(mocks.pair).toHaveBeenCalledWith()
    expect(mocks.revoke).toHaveBeenCalledWith()
  })

  it('login 把账号与口令原样交给服务并返回最新状态;logout 无参调用服务', async () => {
    const status = { enabled: true, state: 'online', account: 'teacher', authIssue: null }
    mocks.getStatus.mockReturnValue(status)
    await expect(
      handlerFor(IPC.IPC_REMOTE_ACCESS_LOGIN)({}, 'teacher', 'correct horse battery'),
    ).resolves.toEqual(status)
    await expect(handlerFor(IPC.IPC_REMOTE_ACCESS_LOGOUT)({})).resolves.toEqual(status)
    expect(mocks.login).toHaveBeenCalledWith('teacher', 'correct horse battery')
    expect(mocks.logout).toHaveBeenCalledWith()
  })

  it('访问钥匙:生成 / 作废无参调用服务并返回最新状态;查看只回载荷本身', async () => {
    const status = { enabled: true, state: 'online', accessKey: { present: true } }
    const payload = { v: 1, kind: 'key', deviceId: 'device', code: 'key-code' }
    mocks.getStatus.mockReturnValue(status)
    mocks.keyShow.mockResolvedValue(payload)
    await expect(handlerFor(IPC.IPC_REMOTE_ACCESS_KEY_CREATE)({})).resolves.toEqual(status)
    await expect(handlerFor(IPC.IPC_REMOTE_ACCESS_KEY_SHOW)({})).resolves.toEqual(payload)
    await expect(handlerFor(IPC.IPC_REMOTE_ACCESS_KEY_REVOKE)({})).resolves.toEqual(status)
    expect(mocks.keyCreate).toHaveBeenCalledWith()
    expect(mocks.keyShow).toHaveBeenCalledWith()
    expect(mocks.keyRevoke).toHaveBeenCalledWith()
  })

  it('登录失败:按统一信封返回结构化错误,渲染层据此提示;错误里不回显口令', async () => {
    mocks.login.mockRejectedValue(new Error('中继账号或密码不正确，请重新登录。'))
    const result = (await handlerFor(IPC.IPC_REMOTE_ACCESS_LOGIN)(
      {},
      'teacher',
      'wrong-password',
    )) as { success: boolean; error?: string }
    expect(result.success).toBe(false)
    expect(result.error).toContain('不正确')
    expect(result.error).not.toContain('wrong-password')
  })
})
