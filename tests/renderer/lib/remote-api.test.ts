import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_REMOTE_ACCESS_LOGIN, IPC_REMOTE_ACCESS_LOGOUT, IPC_REMOTE_ACCESS_PAIR, IPC_REMOTE_ACCESS_REVOKE, IPC_REMOTE_ACCESS_START, IPC_REMOTE_ACCESS_STATUS, IPC_REMOTE_ACCESS_STOP } from '@shared/ipc-channels'

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue({ state: 'online' }))
vi.mock('@shared/ipc-runtime', () => ({ ipcInvoke: invoke }))

import { createRemoteAccessApi, withRemoteAccessApi } from '../../../src/renderer/lib/remote-api'
import type { WindowAPI } from '../../../src/renderer/lib/window-api'

describe('remoteAccess renderer API', () => {
  beforeEach(() => invoke.mockClear())

  it('每个方法准确映射 shared IPC 常量,不携带 token/私钥', async () => {
    const api = createRemoteAccessApi()
    await api.status()
    await api.start()
    await api.stop()
    await api.pair()
    await api.revoke()
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      IPC_REMOTE_ACCESS_STATUS,
      IPC_REMOTE_ACCESS_START,
      IPC_REMOTE_ACCESS_STOP,
      IPC_REMOTE_ACCESS_PAIR,
      IPC_REMOTE_ACCESS_REVOKE,
    ])
    expect(invoke.mock.calls.every(([, ...args]) => args.length === 0)).toBe(true)
  })

  it('login 只把账号与口令原样交给主进程校验,logout 无参', async () => {
    const api = createRemoteAccessApi()
    await api.login('teacher', 'correct horse battery')
    await api.logout()
    expect(invoke.mock.calls).toEqual([
      [IPC_REMOTE_ACCESS_LOGIN, 'teacher', 'correct horse battery'],
      [IPC_REMOTE_ACCESS_LOGOUT],
    ])
  })

  it('在 renderer 边界聚合 remoteAccess,不修改 preload 工厂', () => {
    const original = { sys: {} } as WindowAPI
    const api = withRemoteAccessApi(original)
    expect(api).not.toBe(original)
    expect(api.sys).toBe(original.sys)
    expect(api.remoteAccess.status).toBeTypeOf('function')
    expect(original).not.toHaveProperty('remoteAccess')
  })
})
