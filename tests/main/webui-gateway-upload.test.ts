// =============================================================
// batch 249 — WebUI 网关的上传收件:超限/繁忙时如实回应并关连接;同时在收的上传有上限;
// 网关启动时清掉暂存目录里的旧文件(设置里引用的证书/私钥保留),运行中隔段时间顺手清
//
// 缺陷形态:① 整份正文先读进主进程内存(上限 200 MB,峰值约两倍)再一次性写盘;
// ② 同时在收的上传没有上限;③ 声明超限的请求被「读完再回 413」——响应还是 keep-alive,
//    客户端剩下的正文会被当成下一条请求;④ webui-uploads 只有恢复出厂才清。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import http from 'node:http'
import type { ClientRequest } from 'node:http'
import path from 'node:path'

vi.mock('electron', async () =>
  (
    await import('./helpers/electron-mock')
  ).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import {
  MAX_UPLOAD_BYTES,
  UPLOAD_RETENTION_DAYS,
} from '../../src/main/services/webui/upload'
import { type GatewayHandle, startWebUiGateway } from '../../src/main/services/webui/gateway'
import { resolveUploadedFile } from '../../src/main/services/webui/file-plane'

const tmpDir = path.join(fileTmpDir(), `webui-gw-upload-${Date.now()}`)
const uploadsDir = path.join(tmpDir, 'uploads')
const TOKEN = 'secret-token'
let gateway: GatewayHandle | null = null

beforeAll(async () => {
  await fsp.mkdir(uploadsDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
})

afterEach(async () => {
  await gateway?.close()
  gateway = null
  vi.useRealTimers()
  // Windows 上还开着的写流会让 rm 失败:先等服务端把半截文件删干净
  await waitFor(async () => (await namesIn()).every((n) => !n.startsWith('.part-'))).catch(() => {})
  await fsp.rm(uploadsDir, { recursive: true, force: true })
  await fsp.mkdir(uploadsDir, { recursive: true })
})

afterAll(async () => {
  await gateway?.close()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

async function startHttp(extra: { protectedUploads?: string[] } = {}): Promise<GatewayHandle> {
  gateway = await startWebUiGateway({
    port: 0,
    token: TOKEN,
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: tmpDir,
    uploadsDir,
    ...extra,
  })
  return gateway
}

/** 发一段就停住的上传(正文没发完),用来占住一个收件名额 */
function stalledUpload(port: number): ClientRequest {
  const req = http.request({
    hostname: '127.0.0.1',
    port,
    path: '/upload',
    method: 'POST',
    headers: {
      'content-length': '1000',
      'x-ea-token': TOKEN,
      'x-filename': 'slow.bin',
    },
  })
  req.on('error', () => {
    /* 测试结束时会主动掐断 */
  })
  req.write(Buffer.alloc(16, 0x61))
  return req
}

function postUpload(
  port: number,
  body: Buffer,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/upload',
        method: 'POST',
        headers: {
          'content-length': String(body.length),
          'x-ea-token': TOKEN,
          'x-filename': encodeURIComponent('roster.xlsx'),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    if (headers['content-length'] === undefined) req.write(body)
    req.end()
  })
}

async function waitFor(check: () => Promise<boolean>, ms = 4000): Promise<void> {
  // 截止时间用 performance.now():有的用例把 Date 换成了假时钟,Date.now() 不再往前走
  const deadline = performance.now() + ms
  while (performance.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error('condition not met in time')
}

async function namesIn(): Promise<string[]> {
  return (await fsp.readdir(uploadsDir)).sort()
}

async function ageFile(file: string, days: number): Promise<void> {
  const old = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  await fsp.utimes(file, old, old)
}

describe('网关上传收件', () => {
  it('带令牌 POST /upload 落盘并返回 opaque fileId', async () => {
    const gw = await startHttp()
    const res = await postUpload(gw.port, Buffer.from('hello'))
    expect(res.status).toBe(200)
    const data = JSON.parse(res.text) as {
      success: boolean
      fileId: string
      name: string
      size: number
    }
    expect(data).toMatchObject({ success: true, name: 'roster.xlsx', size: 5 })
    expect(data.fileId).toMatch(/^f_[A-Za-z0-9_-]+$/)
    expect(data).not.toHaveProperty('path')
    const uploaded = await resolveUploadedFile(data.fileId, {
      ownerClientId: decodeURIComponent(
        /ea_cid=([^;]+)/.exec(res.headers['set-cookie']?.[0] || '')?.[1] || '',
      ).split('.')[0],
      uploadsDir,
    })
    expect(path.dirname(uploaded.path)).toBe(await fsp.realpath(uploadsDir))
    expect(await fsp.readFile(uploaded.path, 'utf8')).toBe('hello')
    expect(await namesIn()).toEqual([path.basename(uploaded.path)])
  })

  it('声明的 Content-Length 超限 → 立刻 413,且响应要求关闭连接(不读完正文)', async () => {
    const gw = await startHttp()
    const res = await postUpload(gw.port, Buffer.alloc(0), {
      'content-length': String(MAX_UPLOAD_BYTES + 1),
    })
    expect(res.status).toBe(413)
    expect(res.headers.connection).toBe('close')
    expect(res.text).toContain('too large')
  })

  it('同时在收的上传到上限 → 多出来的直接 503(带 Retry-After),不读正文;名额释放后恢复', async () => {
    const gw = await startHttp()
    const stalled = Array.from({ length: 4 }, () => stalledUpload(gw.port))
    try {
      await waitFor(async () => (await namesIn()).filter((n) => n.startsWith('.part-')).length === 4)
      const res = await Promise.race([
        postUpload(gw.port, Buffer.from('late')),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('fifth upload was not rejected')), 3000),
        ),
      ])
      expect(res.status).toBe(503)
      expect(res.headers['retry-after']).toBe('2')
      expect(res.headers.connection).toBe('close')
    } finally {
      for (const req of stalled) req.destroy()
    }
    // 名额随连接掐断释放(半截文件删掉之后才放):后面的上传照常收
    await waitFor(async () => (await namesIn()).every((n) => !n.startsWith('.part-')))
    await expect(postUpload(gw.port, Buffer.from('after'))).resolves.toMatchObject({ status: 200 })
  })

  it('网关启动时清掉过期上传;保留名单里的(网页版选的证书/私钥)与新文件不动', async () => {
    await fsp.writeFile(path.join(uploadsDir, 'old.bin'), 'old')
    await fsp.writeFile(path.join(uploadsDir, 'fresh.bin'), 'fresh')
    const cert = path.join(uploadsDir, '1700000000000-ab12cd34-cert.pem')
    await fsp.writeFile(cert, 'cert')
    await ageFile(path.join(uploadsDir, 'old.bin'), UPLOAD_RETENTION_DAYS + 1)
    await ageFile(cert, UPLOAD_RETENTION_DAYS + 1)
    await startHttp({ protectedUploads: [cert] })
    await waitFor(async () => !(await namesIn()).includes('old.bin'))
    expect(await namesIn()).toEqual(['1700000000000-ab12cd34-cert.pem', 'fresh.bin'])
  })

  it('运行中离上次清理超过间隔时,收完一个文件顺手清旧文件', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const gw = await startHttp()
    await fsp.writeFile(path.join(uploadsDir, 'later-old.bin'), 'old')
    await ageFile(path.join(uploadsDir, 'later-old.bin'), UPLOAD_RETENTION_DAYS + 1)
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000)
    const res = await postUpload(gw.port, Buffer.from('new'))
    expect(res.status).toBe(200)
    await waitFor(async () => !(await namesIn()).includes('later-old.bin'))
  })

  it('关停时正在收的上传被掐断,不留下半截文件', async () => {
    const gw = await startHttp()
    const req = stalledUpload(gw.port)
    await waitFor(async () => (await namesIn()).some((n) => n.startsWith('.part-')))
    await gw.close()
    gateway = null
    req.destroy()
    await waitFor(async () => (await namesIn()).filter((n) => n.startsWith('.part-')).length === 0)
  })
})
