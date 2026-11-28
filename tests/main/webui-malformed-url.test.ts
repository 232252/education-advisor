// =============================================================
// batch 97 — 网关 new URL 无守卫: 畸形绝对形式请求行(GET http://[ )
// 使 tokenFromRequest/onRequest/onUpgrade 的 new URL 抛 Invalid URL:
// admit 无 try → 未鉴权请求即 uncaughtException,响应永不落定连接泄漏。
// 契约: 畸形请求目标回 400(或安全断连),零 uncaught,服务保持可用。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({ extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } } }),
)

import { startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-badurl-${Date.now()}`)
let gw: Awaited<ReturnType<typeof startWebUiGateway>>

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
  gw = await startWebUiGateway({
    port: 0,
    token: 'tk',
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
  })
})
afterAll(async () => {
  await gw?.close().catch(() => {})
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

/** 原始 socket 发畸形请求行,收集响应(3s 超时判挂起) */
function rawRequest(requestLine: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(gw.port, '127.0.0.1', () => {
      sock.write(`${requestLine}\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
    })
    let data = ''
    const timer = setTimeout(() => {
      sock.destroy()
      resolve(data || 'TIMEOUT')
    }, 3000)
    sock.on('data', (c) => {
      data += c
    })
    sock.on('close', () => {
      clearTimeout(timer)
      resolve(data)
    })
    sock.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

function get(pathName: string): Promise<number> {
  const sep = pathName.includes('?') ? '&' : '?'
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${gw.port}${pathName}${sep}k=tk`, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      })
      .on('error', reject)
  })
}

describe('gateway — 畸形请求目标', () => {
  it('绝对形式畸形 URL 回 400 不挂起,零 uncaught,服务保持可用', async () => {
    const uncaught: unknown[] = []
    const onUncaught = (err: unknown) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      const resp = await rawRequest('GET http://[ HTTP/1.1')
      // 缺陷形态: new URL 抛错 → 响应永挂(TIMEOUT) + uncaughtException
      expect(resp).not.toBe('TIMEOUT')
      expect(resp).toMatch(/HTTP\/1\.1 400/)
      await new Promise((r) => setTimeout(r, 100))
      expect(uncaught).toHaveLength(0)
      const again = await get('/')
      expect(again).toBe(200)
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  })

  it('畸形百分号路径的带令牌请求不崩溃(400 或正常处理)', async () => {
    const uncaught: unknown[] = []
    const onUncaught = (err: unknown) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      const resp = await rawRequest('GET /%zz?k=tk HTTP/1.1')
      expect(resp).not.toBe('TIMEOUT')
      await new Promise((r) => setTimeout(r, 100))
      expect(uncaught).toHaveLength(0)
      const again = await get('/')
      expect(again).toBe(200)
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  })
})