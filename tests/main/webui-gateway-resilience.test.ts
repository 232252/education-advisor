// =============================================================
// webui gateway — 异常不得崩溃主进程
//
// 缺陷1: serveStatic 的 statSync/createReadStream 无错误处理,
//        文件检查后被删/无权限 → 未捕获异常。
// 缺陷2: WS send 型消息处理器同步抛错 → handleWsMessage 拒绝被
//        void 吞掉 → unhandledRejection。invoke 有 try/catch,send 没有。
// =============================================================

import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  protocol: { handle: vi.fn() },
}))

import { registerSendHandler } from '../../src/main/ipc/handle'
import { startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(os.tmpdir(), `webui-resilience-${Date.now()}`)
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

function get(pathName: string): Promise<{ status: number; body: string }> {
  const sep = pathName.includes('?') ? '&' : '?'
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${gw.port}${pathName}${sep}k=tk`, (res) => {
        let body = ''
        res.on('data', (c) => {
          body += c
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      })
      .on('error', reject)
  })
}

describe('gateway — 静态文件异常', () => {
  it('请求不存在的静态资源回退 index 或 404,不崩溃', async () => {
    const r = await get('/no-such-asset.js')
    expect([200, 404]).toContain(r.status)
    // 服务仍活着
    const again = await get('/')
    expect(again.status).toBe(200)
  })

  it('目录请求不崩溃(回退 index)', async () => {
    await fsp.mkdir(path.join(tmpDir, 'subdir'), { recursive: true })
    const r = await get('/subdir')
    expect([200, 404]).toContain(r.status)
  })
})

describe('gateway — WS send 处理器抛错', () => {
  it('send 处理器同步抛错不产生 unhandledRejection,连接保持可用', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown) => unhandled.push(err)
    process.on('unhandledRejection', onUnhandled)
    try {
      registerSendHandler('test:boom', () => {
        throw new Error('handler exploded')
      })
      const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws?k=tk`)
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve())
        ws.on('error', reject)
      })
      ws.send(JSON.stringify({ type: 'send', channel: 'test:boom', args: [] }))
      // 等事件循环充分运转,让潜在的 unhandledRejection 暴露
      await new Promise((r) => setTimeout(r, 200))
      expect(unhandled).toHaveLength(0)
      // 连接仍可用:再发一条正常消息不报错
      ws.send(JSON.stringify({ type: 'send', channel: 'test:nonexistent', args: [] }))
      await new Promise((r) => setTimeout(r, 100))
      expect(ws.readyState).toBe(WebSocket.OPEN)
      ws.close()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})