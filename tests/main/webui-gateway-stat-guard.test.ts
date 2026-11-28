// =============================================================
// batch 87 — serveStatic statSync 抛错不得崩主进程
// 缺陷: existsSync 与 statSync 之间文件被删/独占(EBUSY/EACCES),
// statSync 同步抛错,onRequest 无 try → uncaughtException。
// batch62 只修了读流 error,statSync 漏网。
// 契约: stat 异常按回退/404 处理,服务保持可用。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({ extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } } }),
)

import { startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-stat-guard-${Date.now()}`)
let gw: Awaited<ReturnType<typeof startWebUiGateway>>

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
  await fsp.writeFile(path.join(tmpDir, 'asset.js'), 'console.log(1)')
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
      .on('error', (err) => resolve({ status: -1, body: String(err) }))
  })
}

describe('gateway — statSync 异常兜底', () => {
  it('statSync 抛错不崩溃主进程,服务保持可用', async () => {
    const realStat = fs.statSync
    const spy2 = vi.spyOn(fs, 'statSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      if (String(p).endsWith('asset.js')) {
        throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
      }
      return (realStat as (...a: unknown[]) => unknown)(p, ...rest)
    }) as typeof fs.statSync)
    const uncaught: unknown[] = []
    const onUncaught = (err: unknown) => uncaught.push(err)
    process.on('uncaughtException', onUncaught)
    try {
      const r = await Promise.race([
        get('/asset.js'),
        new Promise<{ status: number; body: string }>((resolve) =>
          setTimeout(() => resolve({ status: -2, body: 'timeout' }), 3000),
        ),
      ])
      // 不得挂起;stat 失败按回退 index(200)或 404/中断处理
      expect(r.status).not.toBe(-2)
      await new Promise((r2) => setTimeout(r2, 100))
      expect(uncaught).toHaveLength(0)
      spy2.mockRestore()
      const again = await get('/')
      expect(again.status).toBe(200)
    } finally {
      spy2.mockRestore()
      process.off('uncaughtException', onUncaught)
    }
  })
})
