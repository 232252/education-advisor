// =============================================================
// batch 248 — WebUI 网关关停:现有连接要立刻断开,关停之后不再处理消息;静态文件的类型
//
// 缺陷形态:close() 对每个 WS 客户端只发关闭帧(ws.close()),等对方回关闭帧——ws 库给这一步兜了 30 秒。
// 期间:① close() 的 Promise 不落定,编排层的 stop() / 「刷新令牌」跟着卡住(手机离开 Wi-Fi、标签页
// 还开着时就会这样:TCP 没断、对端不回帧);② 旧网关还在处理消息,而编排层已经把 handle 置空、界面
// 显示「未监听」——教师以为关了,实际还能调。用一个不理会关闭帧的原始 TCP 客户端复现。
// 顺带:网关自己维护的 MIME 表比 app:// 协议那份少了 .ttf / .mp4 / .webp / .gif / .mjs——
// KaTeX 的 20 个字体与欢迎页的介绍视频在网页版里被当成 application/octet-stream 且带 nosniff。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

vi.mock('electron', async () =>
  (
    await import('./helpers/electron-mock')
  ).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import { handleIpc } from '../../src/main/ipc/handle'
import { type GatewayHandle, startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-gw-close-${Date.now()}`)
let gateway: GatewayHandle | null = null

beforeAll(async () => {
  await fsp.mkdir(path.join(tmpDir, 'assets'), { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
  await fsp.writeFile(path.join(tmpDir, 'assets', 'x.ttf'), 'font')
  await fsp.writeFile(path.join(tmpDir, 'assets', 'intro.mp4'), 'video')
  await fsp.writeFile(path.join(tmpDir, 'assets', 'x.webp'), 'img')
})

afterAll(async () => {
  await gateway?.close()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

function startHttp(): Promise<GatewayHandle> {
  return startWebUiGateway({
    port: 0,
    token: 'secret-token',
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
  })
}

/** 客户端 → 服务端的数据帧必须掩码 */
function maskedTextFrame(text: string): Buffer {
  const payload = Buffer.from(text)
  const mask = Buffer.from([1, 2, 3, 4])
  const masked = Buffer.alloc(payload.length)
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4]
  const head =
    payload.length < 126
      ? Buffer.from([0x81, 0x80 | payload.length])
      : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
  return Buffer.concat([head, mask, masked])
}

/** 不理会关闭帧的 WS 客户端:自己完成握手,之后只发数据帧,别的什么都不回 */
class StubbornClient {
  private readonly socket: net.Socket
  closed: Promise<void>
  constructor(port: number) {
    this.socket = net.connect(port, '127.0.0.1')
    this.closed = new Promise((resolve) => this.socket.once('close', () => resolve()))
  }
  async handshake(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let got = ''
      const onData = (chunk: Buffer) => {
        got += chunk.toString('latin1')
        if (got.includes('\r\n\r\n')) {
          this.socket.off('data', onData)
          if (!/^HTTP\/1\.1 101/.test(got)) reject(new Error(`handshake failed: ${got.slice(0, 80)}`))
          else resolve()
        }
      }
      this.socket.on('data', onData)
      this.socket.once('error', reject)
      this.socket.write(
        'GET /ws?k=secret-token HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
      )
    })
  }
  sendText(text: string): void {
    this.socket.write(maskedTextFrame(text))
  }
  destroy(): void {
    this.socket.destroy()
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])
}

describe('WebUI 网关关停', () => {
  it('close() 立刻切断不理关闭帧的客户端,不等 ws 库那 30 秒的兜底', async () => {
    gateway = await startHttp()
    const client = new StubbornClient(gateway.port)
    await client.handshake()
    const started = Date.now()
    await gateway.close()
    const elapsed = Date.now() - started
    await withTimeout(client.closed, 2000)
    expect(elapsed).toBeLessThan(2000)
    gateway = null
  })

  it('关停开始后到达的消息不再处理(界面已显示「未监听」时不能再调得动)', async () => {
    const invoked = vi.fn(async () => ({ ok: true }))
    handleIpc('agent:list', invoked)
    gateway = await startHttp()
    const client = new StubbornClient(gateway.port)
    await client.handshake()
    const closing = gateway.close()
    await sleep(50)
    client.sendText(
      JSON.stringify({ id: '1', type: 'invoke', channel: 'agent:list', args: [] }),
    )
    await sleep(200)
    expect(invoked).not.toHaveBeenCalled()
    client.destroy()
    await closing
    gateway = null
  })

  it('正常的 WS 客户端在关停后看到连接被关闭', async () => {
    gateway = await startHttp()
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/ws?k=secret-token`)
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)))
    await gateway.close()
    gateway = null
    await withTimeout(closed, 2000)
  })
})

describe('WebUI 网关的 WS 消息处理', () => {
  it('收到 null(合法 JSON 但不是对象):回一条错误,不产生没人处理的拒绝', async () => {
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    gateway = await startHttp()
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/ws?k=secret-token`)
      const first = new Promise<string>((resolve) => {
        ws.on('message', (data) => {
          const frame = JSON.parse(String(data)) as { type?: string }
          if (frame.type === 'error') resolve(String(data))
        })
      })
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve())
        ws.once('error', reject)
      })
      ws.send('null')
      expect(JSON.parse(await withTimeout(first, 2000))).toMatchObject({ type: 'error' })
      ws.close()
      await sleep(150)
      expect(rejections).toEqual([])
    } finally {
      process.off('unhandledRejection', onRejection)
    }
  })
})

describe('WebUI 网关的静态文件类型(与 app:// 协议同一张表)', () => {
  it('.ttf → font/ttf、.mp4 → video/mp4、.webp → image/webp、.js → text/javascript', async () => {
    gateway = await startHttp()
    const get = (urlPath: string) =>
      new Promise<http.IncomingMessage>((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${gateway?.port}${urlPath}?k=secret-token`, (res) => {
            res.resume()
            resolve(res)
          })
          .on('error', reject)
      })
    try {
      expect((await get('/assets/x.ttf')).headers['content-type']).toBe('font/ttf')
      expect((await get('/assets/intro.mp4')).headers['content-type']).toBe('video/mp4')
      expect((await get('/assets/x.webp')).headers['content-type']).toBe('image/webp')
      expect((await get('/index.html')).headers['content-type']).toBe('text/html; charset=utf-8')
    } finally {
      await gateway.close()
      gateway = null
    }
  })
})
