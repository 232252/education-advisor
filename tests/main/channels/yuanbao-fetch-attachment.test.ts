// =============================================================
// batch 199 — 元宝收附件:文件名路径穿越 / 下载无上限 / 写进系统临时目录
//
// 缺陷形态(合并自 feat/connection-center-more-channels):YuanbaoChannelAdapter
// .fetchAttachment 把入站消息里的 fileName 直接拼到 mediaDir(系统临时目录下的
// ea-yuanbao-media)再 writeFile:
//   const path = join(this.mediaDir, name); await writeFile(path, buf)
// - fileName 来自远端发送者 —— "..\\..\\..\\...\\settings.json" 可把下载内容写到
//   任意路径(应用数据/启动项),内容与名字都由对方控制;
// - 下载不设上限,整个响应读进内存;
// - 附件地址(fileKey)同样来自入站消息,本机直接抓取,可指向内网/本机服务;
// - 落在系统临时目录而非渠道专属目录,出厂重置清不到,也绕开了通用件的
//   文件名清洗与目录边界校验。
//
// 契约:
//   1) 落盘走渠道通用件 writeAttachmentBytes:文件名清洗 + 目录边界校验 +
//      时间戳/随机段防覆盖;目录用连接上下文给的 ctx.filesDir;
//   2) 下载地址只允许公网 http(s)(与本机抓取的出站媒体同一口径);
//   3) 大小上限双检:声明长度超限不读正文,无声明长度按实际字节兜底;
//   4) 一切失败返回 { ok:false, error },不抛、不落半份文件。
// =============================================================

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { writeAttachmentBytes } from '../../../src/main/services/channels/runtime/attachment-store'
import {
  YUANBAO_MAX_ATTACHMENT_BYTES,
} from '../../../src/main/services/channels/adapters/yuanbao/constants'
import { YuanbaoChannelAdapter } from '../../../src/main/services/channels/adapters/yuanbao'

type FetchResult = Response & { arrayBuffer: ReturnType<typeof vi.fn> }

function response(init: { ok?: boolean; status?: number; body?: Uint8Array; contentLength?: number | null }): FetchResult {
  const { ok = true, status = 200, body = new Uint8Array([1, 2, 3]), contentLength } = init
  const arrayBuffer = vi.fn(async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength))
  return {
    ok,
    status,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-length' ? (contentLength == null ? null : String(contentLength)) : null) },
    arrayBuffer,
  } as unknown as FetchResult
}

describe('元宝 fetchAttachment — 落盘与下载边界', () => {
  let root: string
  let filesDir: string
  let outsideDir: string
  let adapter: YuanbaoChannelAdapter

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'yuanbao-att-'))
    filesDir = path.join(root, 'channels', 'yuanbao', 'files')
    outsideDir = path.join(root, 'elsewhere')
    mkdirSync(outsideDir, { recursive: true })
    adapter = new YuanbaoChannelAdapter()
    // 只接入收附件所需的最小上下文(不走 connect:那会建 WebSocket)
    Object.assign(adapter, {
      ctx: { filesDir, config: {}, bridge: { onMessage: vi.fn(), onStatus: vi.fn() } },
      tokenManager: null,
    })
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const att = (fileName?: string, url = 'https://cdn.example/a.png') =>
    ({ kind: 'image', fileKey: url, fileName }) as never
  const msg = { chat: { id: 'u1', type: 'p2p' } } as never

  it('文件名带路径穿越: 仍落在渠道目录内,目录外没有多出任何文件', async () => {
    const fetchImpl = vi.fn(async () => response({ body: new Uint8Array([9, 9, 9]) }))
    Object.assign(adapter, { fetchImpl })
    const r = await adapter.fetchAttachment(msg, att(`..${path.sep}..${path.sep}..${path.sep}evil.json`))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(path.dirname(r.path)).toBe(path.resolve(filesDir))
    expect(existsSync(r.path)).toBe(true)
    expect(readdirSync(outsideDir)).toEqual([])
    // 清洗后的名字不含路径分隔符
    expect(path.basename(r.path)).not.toMatch(/[\\/]/)
  })

  it('声明长度超限: 不读正文、不落盘,给可读原因', async () => {
    const res = response({
      contentLength: YUANBAO_MAX_ATTACHMENT_BYTES + 1,
    })
    const fetchImpl = vi.fn(async () => res)
    Object.assign(adapter, { fetchImpl })
    const r = await adapter.fetchAttachment(msg, att())
    expect(r).toMatchObject({ ok: false })
    expect((r as { error: string }).error).toMatch(/过大/)
    expect(res.arrayBuffer).not.toHaveBeenCalled()
    expect(existsSync(filesDir) ? readdirSync(filesDir) : []).toEqual([])
  })

  it('无声明长度但实际字节超限: 拒绝且不落盘', async () => {
    const fetchImpl = vi.fn(async () =>
      response({ body: new Uint8Array(YUANBAO_MAX_ATTACHMENT_BYTES + 1) }),
    )
    Object.assign(adapter, { fetchImpl })
    const r = await adapter.fetchAttachment(msg, att())
    expect(r).toMatchObject({ ok: false })
    expect((r as { error: string }).error).toMatch(/过大/)
    expect(existsSync(filesDir) ? readdirSync(filesDir) : []).toEqual([])
  })

  it('附件地址指向本机/内网: 不发请求', async () => {
    const fetchImpl = vi.fn()
    Object.assign(adapter, { fetchImpl })
    for (const bad of [
      'http://127.0.0.1:19876/api/tags',
      'http://192.168.1.10/router',
      'http://169.254.169.254/latest/meta-data/',
    ]) {
      const r = await adapter.fetchAttachment(msg, att('x.bin', bad))
      expect(r, bad).toMatchObject({ ok: false })
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('非 http(s) 地址 / 未连接: 返回可读失败,不抛', async () => {
    const r1 = await adapter.fetchAttachment(msg, att('x', 'file:///etc/passwd'))
    expect(r1).toMatchObject({ ok: false })
    Object.assign(adapter, { ctx: null })
    const r2 = await adapter.fetchAttachment(msg, att())
    expect(r2).toMatchObject({ ok: false })
    expect((r2 as { error: string }).error).toMatch(/未连接/)
  })

  it('HTTP 失败: 返回带状态码的原因,不落盘', async () => {
    Object.assign(adapter, { fetchImpl: vi.fn(async () => response({ ok: false, status: 404 })) })
    const r = await adapter.fetchAttachment(msg, att())
    expect(r).toEqual({ ok: false, error: '下载失败 HTTP 404' })
  })

  it('正常下载: 存进 ctx.filesDir,文件名保留、带防重名前缀(回归锚)', async () => {
    const fetchImpl = vi.fn(async () => response({ body: new Uint8Array([1, 2, 3, 4]) }))
    Object.assign(adapter, { fetchImpl })
    const r = await adapter.fetchAttachment(msg, att('作业.png'))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.bytes).toBe(4)
    expect(path.basename(r.path)).toMatch(/^\d{14}_[0-9a-f]{8}_作业\.png$/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe('https://cdn.example/a.png')
    // 同名再来一份不覆盖前一份
    const r2 = await adapter.fetchAttachment(msg, att('作业.png'))
    expect(r2.ok && r2.path).not.toBe(r.path)
    expect(existsSync(r.path)).toBe(true)
  })

  it('共用件本身: writeAttachmentBytes 对穿越文件名的目录边界校验(回归锚)', async () => {
    const saved = await writeAttachmentBytes({
      bytes: new Uint8Array([1]),
      fileName: '..\\..\\x.json',
      kind: 'file',
      dir: filesDir,
      logScope: 'test',
    })
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(path.dirname(saved.saved.path)).toBe(path.resolve(filesDir))
    }
  })
})
