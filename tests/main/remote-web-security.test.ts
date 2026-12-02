import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { WebSocket } from 'ws'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import { startWebUiGateway } from '../../src/main/services/webui/gateway'
import { remoteWebSecurityHeaders } from '../../src/main/services/webui/security'

const root = path.join(fileTmpDir(), 'remote-web-security')
const token = 'remote-security-token'
let remote: Awaited<ReturnType<typeof startWebUiGateway>>
let normal: Awaited<ReturnType<typeof startWebUiGateway>>

function get(
  port: number,
  options: { host?: string; origin?: string; path?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: options.path ?? `/?k=${token}`,
        headers: {
          ...(options.host ? { Host: options.host } : {}),
          ...(options.origin ? { Origin: options.origin } : {}),
        },
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

beforeAll(async () => {
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>remote</title>')
  const base = {
    port: 0,
    token,
    protocol: 'http' as const,
    bind: 'loopback' as const,
    ipv6: false,
    rendererRoot: root,
    uploadsDir: path.join(root, 'uploads'),
    principalForRequest: () => 'teacher' as const,
    surface: 'remote-web' as const,
  }
  remote = await startWebUiGateway({
    ...base,
    allowedOrigins: ['https://relay.example'],
    extraSecurityHeaders: remoteWebSecurityHeaders(),
  })
  normal = await startWebUiGateway(base)
})

afterAll(async () => {
  await Promise.all([remote?.close(), normal?.close()])
})

describe('remote-web security headers and host boundary', () => {
  it('远程响应带严格 CSP，普通网关不受影响', async () => {
    const secured = await get(remote.port)
    expect(secured.status).toBe(200)
    expect(secured.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(secured.headers['content-security-policy']).toContain("object-src 'none'")
    expect(secured.headers['content-security-policy']).toContain("base-uri 'self'")
    const plain = await get(normal.port)
    expect(plain.status).toBe(200)
    expect(plain.headers['content-security-policy']).toBeUndefined()
  })

  it('只允许中心 Origin，但仍拒绝非 loopback Host', async () => {
    expect((await get(remote.port, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await get(remote.port, { origin: 'https://relay.example' })).status).toBe(200)
    // Go Agent 负责重写为 loopback Host；网关本身不能为了远程面放开 Host 校验。
    expect((await get(remote.port, { host: 'relay.example' })).status).toBe(403)
    expect((await get(remote.port, { host: '127.0.0.1' })).status).toBe(200)
  })

  it('remote-web 的 native 管理通道在 WS handler 前拒绝', async () => {
    const frame = await new Promise<{ type: string; code?: string }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${remote.port}/ws?k=${token}`)
      ws.once('open', () => {
        ws.send(JSON.stringify({ id: 'remote-start', type: 'invoke', channel: 'remote:start', args: [] }))
      })
      ws.on('message', (raw) => {
        const parsed = JSON.parse(String(raw)) as { type: string; code?: string; id?: string }
        if (parsed.id === 'remote-start') {
          ws.close()
          resolve(parsed)
        }
      })
      ws.once('error', reject)
    })
    expect(frame).toMatchObject({ type: 'error', code: 'NATIVE_CAPABILITY_DENIED' })
  })
})
