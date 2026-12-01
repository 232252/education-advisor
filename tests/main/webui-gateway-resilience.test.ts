// =============================================================
// webui gateway — 异常不得崩溃主进程
//
// 缺陷1: serveStatic 的 statSync/createReadStream 无错误处理,
//        文件检查后被删/无权限 → 未捕获异常。
// 缺陷2: WS send 型消息处理器同步抛错 → handleWsMessage 拒绝被
//        void 吞掉 → unhandledRejection。invoke 有 try/catch,send 没有。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({ extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } } }),
)

import { registerSendHandler } from '../../src/main/ipc/handle'
import { startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-resilience-${Date.now()}`)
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
    principalForRequest: () => 'admin',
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

  it('batch62: existsSync 通过后读流 error 不崩溃主进程,服务保持可用', async () => {
    // 注入: 检查通过后 createReadStream 返回发 error 的流
    // (真实场景: 文件被删/占用 EACCES/EBUSY,existsSync 与 open 之间竞态)
    const { PassThrough } = await import('node:stream')
    const realCreate = fs.createReadStream
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((p: unknown) => {
      const s = new PassThrough()
      queueMicrotask(() => s.emit('error', new Error('EBUSY: resource busy')))
      return s
    }) as typeof fs.createReadStream)
    const uncaught: unknown[] = []
    const onUncaught = (err: unknown) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      // 请求存在的确切文件(不走 index 回退),触发读流。
      // 缺陷形态: 流 error 后响应永挂 → 3s 超时中断(生产=连接泄漏+进程崩溃)
      await fsp.writeFile(path.join(tmpDir, 'asset.js'), 'console.log(1)')
      const r = await Promise.race([
        get('/asset.js').catch((err) => ({ status: -1, body: String(err) })),
        new Promise<{ status: number; body: string }>((resolve) =>
          setTimeout(() => resolve({ status: -2, body: 'timeout' }), 3000),
        ),
      ])
      // 修复后应正常完成(200 或流错误被处理后的中断),不得挂起
      expect(r.status).not.toBe(-2)
      await new Promise((r2) => setTimeout(r2, 100))
      expect(uncaught).toHaveLength(0)
      // 服务仍活着
      spy.mockRestore()
      const again = await get('/')
      expect(again.status).toBe(200)
    } finally {
      spy.mockRestore()
      process.off('uncaughtException', onUncaught)
      void realCreate
    }
  })
})

describe('gateway — WS send 处理器抛错', () => {
  it('send 处理器同步抛错不产生 unhandledRejection,连接保持可用', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown) => unhandled.push(err)
    process.on('unhandledRejection', onUnhandled)
    try {
      registerSendHandler('log:write-renderer', () => {
        throw new Error('handler exploded')
      })
      const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws?k=tk`)
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve())
        ws.on('error', reject)
      })
      ws.send(JSON.stringify({ type: 'send', channel: 'log:write-renderer', args: [] }))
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