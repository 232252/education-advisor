import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import { type GatewayHandle, startWebUiGateway } from '../../src/main/services/webui/gateway'

const root = path.join(fileTmpDir(), `webui-dev-proxy-${Date.now()}`)
const token = 'dev-proxy-token'
let upstream: http.Server
let gateway: GatewayHandle
let upstreamPort = 0

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end(`upstream:${req.url}`)
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  upstreamPort = (upstream.address() as AddressInfo).port
  gateway = await startWebUiGateway({
    port: 0,
    token,
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: root,
    uploadsDir: path.join(root, 'uploads'),
    devProxyUrl: `http://127.0.0.1:${upstreamPort}`,
  })
})

afterAll(async () => {
  await gateway?.close()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})

describe('WebUI dev proxy', () => {
  it('相对请求只转发到固定 Vite 上游', async () => {
    const response = await fetch(`http://127.0.0.1:${gateway.port}/assets/app.js?k=${token}`)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('upstream:/assets/app.js?k=dev-proxy-token')
  })

  it('绝对形式请求目标不能覆盖 devProxyUrl', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: gateway.port,
          path: `http://evil.example/private?k=${token}`,
          method: 'GET',
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode || 0))
        },
      )
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(400)
  })
})
