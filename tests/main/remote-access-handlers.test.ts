import * as IPC from '@shared/ipc-channels'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ipcHandle: vi.fn(),
  getStatus: vi.fn(),
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  pair: vi.fn(),
  revoke: vi.fn(async () => {}),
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
})
