// =============================================================
// batch 247 — 凭 Cookie 重访时,网关的 WS 升级要认 Cookie
//
// 第一次用 ?k= 打开后网关种下 Cookie ea_k;之后从书签 / 历史重访没有 k,页面凭 Cookie 打得开。
// 前端的桥(batch247 起)没有 token 也连 /ws——它成立的前提在这里:升级请求带 Cookie、不带 k 时照样放行。
// 这条路此前没有任何用例(webui-token-cookie 只测了从请求头里取 Cookie)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WebSocket } from 'ws'

vi.mock('electron', async () =>
  (
    await import('./helpers/electron-mock')
  ).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import { type GatewayHandle, startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-cookie-ws-${Date.now()}`)
let gateway: GatewayHandle | null = null

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
})

afterAll(async () => {
  await gateway?.close()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

function openWs(url: string, headers: Record<string, string>): Promise<'open' | 'error'> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers, handshakeTimeout: 5000 })
    ws.once('open', () => {
      ws.close()
      resolve('open')
    })
    ws.once('error', () => resolve('error'))
  })
}

describe('WebUI 网关:WS 升级凭 Cookie 鉴权(不带 k 的重访)', () => {
  it('带对的 Cookie → 升级通过;带错的 / 不带 → 拒绝', async () => {
    gateway = await startWebUiGateway({
      port: 0,
      token: 'secret-token',
      protocol: 'http',
      bind: 'loopback',
      ipv6: false,
      rendererRoot: tmpDir,
      uploadsDir: path.join(tmpDir, 'uploads'),
    })
    const url = `ws://127.0.0.1:${gateway.port}/ws`
    expect(await openWs(url, { Cookie: 'ea_k=secret-token' })).toBe('open')
    // 和别的 Cookie 混在一起也认
    expect(await openWs(url, { Cookie: 'other=x; ea_k=secret-token' })).toBe('open')
    expect(await openWs(url, { Cookie: 'ea_k=wrong-token' })).toBe('error')
    expect(await openWs(url, {})).toBe('error')
  })
})
