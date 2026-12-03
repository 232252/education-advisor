import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { IPC_AGENT_LIST, IPC_SETTINGS_GET } from '@shared/ipc-channels'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)
vi.mock('../../src/main/ipc/handle', () => ({
  hasInvokeHandler: () => true,
  invokeRegisteredHandler: mocks.invoke,
  dispatchSendHandler: vi.fn(),
  createWebInvokeEvent: (_send: unknown, meta: object) => meta,
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))
vi.mock('../../src/main/ipc/broadcast', () => ({ addWebUiFanoutListener: () => () => {} }))

import { type GatewayHandle, startWebUiGateway } from '../../src/main/services/webui/gateway'
import { clientIdCookie } from '../../src/main/services/webui/security'
import { tempDirAsync } from './helpers/temp-dir'

let root: string
let gateway: GatewayHandle
beforeEach(async () => {
  root = await tempDirAsync('ea-idempotency-')
  mocks.invoke.mockReset()
  mocks.invoke.mockImplementation(async (_channel: string, event: { clientId: string }, args: unknown[]) => ({ event, args }))
  gateway = await startWebUiGateway({
    port: 0,
    token: 'idempotency-token',
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: root,
    uploadsDir: path.join(root, 'uploads'),
  })
})
afterEach(async () => {
  await gateway.close()
})

async function connect(headers: Record<string, string> = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/ws?k=idempotency-token`, {
    origin: `http://127.0.0.1:${gateway.port}`,
    headers,
  })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })
  return ws
}

function invoke(
  ws: WebSocket,
  id: string,
  args: unknown[],
  idempotencyKey?: string,
  channel = IPC_SETTINGS_GET,
  clientId?: string,
  undefinedArgs?: number[],
) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const onMessage = (raw: { toString(): string }) => {
      const frame = JSON.parse(raw.toString()) as Record<string, unknown>
      if (frame.id !== id) return
      ws.off('message', onMessage)
      resolve(frame)
    }
    ws.on('message', onMessage)
    ws.once('error', reject)
    ws.send(
      JSON.stringify({
        type: 'invoke',
        id,
        channel,
        args,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(clientId ? { clientId } : {}),
        ...(undefinedArgs ? { undefinedArgs } : {}),
      }),
    )
  })
}

describe('WebUI invoke idempotency', () => {
  it('同 principal+clientId+key 同参数重放返回首次结果,且并发调用合并', async () => {
    const ws = await connect()
    const first = invoke(ws, '1', ['same'], 'replay-1')
    const second = invoke(ws, '1', ['same'], 'replay-1')
    const [a, b] = await Promise.all([first, second])
    expect(a).toEqual(b)
    expect(a.type).toBe('result')
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    const replay = await invoke(ws, '1', ['same'], 'replay-1')
    expect(replay).toEqual(a)
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    ws.close()
  })

  it('同 key 不同 channel/args 返回冲突,不执行', async () => {
    const ws = await connect()
    await invoke(ws, '1', ['a'], 'replay-2')
    const conflict = await invoke(ws, '2', ['b'], 'replay-2')
    expect(conflict.type).toBe('error')
    expect(conflict.message).toContain('conflict')
    const otherChannel = await invoke(ws, '3', ['a'], 'replay-2', IPC_AGENT_LIST)
    expect(otherChannel.type).toBe('error')
    expect(otherChannel.message).toContain('conflict')
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    ws.close()
  })

  it('同 key 的 undefined 与显式 null 视为不同参数并返回冲突', async () => {
    const ws = await connect()
    await invoke(ws, '1', [null], 'undefined-key', IPC_SETTINGS_GET, undefined, [0])
    expect(mocks.invoke.mock.calls[0]?.[2]).toEqual([undefined])
    const conflict = await invoke(ws, '2', [null], 'undefined-key')
    expect(conflict.type).toBe('error')
    expect(conflict.message).toContain('conflict')
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    ws.close()
  })

  it('隐私通道禁用幂等重放，锁定后同 key 仍会重新执行 handler', async () => {
    const ws = await connect()
    await invoke(ws, '1', [], 'privacy-key', 'privacy:list')
    await invoke(ws, '2', [], 'privacy-key', 'privacy:list')
    expect(mocks.invoke).toHaveBeenCalledTimes(2)
    ws.close()
  })

  it('超过 TTL 的同 key 请求重新执行', async () => {
    const ws = await connect()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await invoke(ws, '1', [], 'expires')
      vi.setSystemTime(Date.now() + 5 * 60_000 + 1)
      await invoke(ws, '1', [], 'expires')
      expect(mocks.invoke).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      ws.close()
    }
  })

  it('不同连接的同 key 相互隔离;无 key 的普通写不重放', async () => {
    const first = await connect()
    const second = await connect()
    await invoke(first, '1', [], 'shared-key')
    await invoke(second, '2', [], 'shared-key')
    expect(mocks.invoke).toHaveBeenCalledTimes(2)
    await invoke(first, '3', [])
    await invoke(first, '3', [])
    expect(mocks.invoke).toHaveBeenCalledTimes(4)
    first.close()
    second.close()
  })

  it('标签页稳定 clientId 跨重连保留幂等结果,响应使用当前请求 id', async () => {
    const headers = { Cookie: clientIdCookie('tab-stable-001', 'idempotency-token').split(';')[0] }
    const first = await connect(headers)
    await invoke(first, 'old-id', ['same'], 'reconnect-key', IPC_SETTINGS_GET)
    first.close()
    const second = await connect(headers)
    const replay = await invoke(second, 'new-id', ['same'], 'reconnect-key', IPC_SETTINGS_GET)
    expect(replay.type).toBe('result')
    expect(replay.id).toBe('new-id')
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    second.close()
  })
})
