// =============================================================
// batch 145 — 微信 iLink 媒体下载/上传的字节上限
//
// 缺陷:weixin/media.ts 的下载把 CDN 响应整体 `arrayBuffer()` 进内存,
// 上传把本地文件整体 `readFileSync` 进内存(再加密复制一份),全程没有
// 任何大小上限。飞书侧早就有 MAX_DOWNLOAD_BYTES 双检(constants 同名常量),
// 微信侧漏了 —— 超大视频/恶意 CDN 响应可把主进程内存打满(教师端整窗
// 卡死或被系统杀掉),上传几十 MB 作业照片同理。
//
// 契约:声明长度超限或实际长度超限一律拒绝且不落盘;上传在读文件前拒绝。
// =============================================================

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  WEIXIN_MAX_MEDIA_BYTES,
  WEIXIN_MEDIA_TYPE_IMAGE,
} from '../../src/main/services/channels/adapters/weixin/constants'
import {
  downloadILinkMedia,
  sendImageMessage,
  uploadILinkMedia,
} from '../../src/main/services/channels/adapters/weixin/media'
import {
  aesEcbEncrypt,
  generateRawAesKeyB64,
} from '../../src/main/services/channels/adapters/weixin/media-crypto'
import type { ILinkClient } from '../../src/main/services/channels/adapters/weixin/ilink-client'

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'wx-media-'))
}

/** 最小 Response 桩:只实现 media.ts 用到的部分 */
function fakeResponse(opts: {
  body?: Buffer
  declaredLength?: number
  ok?: boolean
  status?: number
  headers?: Record<string, string>
  json?: unknown
}): Response {
  const body = opts.body ?? Buffer.alloc(0)
  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    headers: {
      get: (name: string) => {
        const lower = name.toLowerCase()
        if (lower === 'content-length') {
          return opts.declaredLength === undefined ? null : String(opts.declaredLength)
        }
        for (const [k, v] of Object.entries(opts.headers ?? {})) {
          if (k.toLowerCase() === lower) return v
        }
        return null
      },
    },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    text: async () => body.toString('utf8'),
    clone: () => fakeResponse(opts),
    json: async () => opts.json,
  } as unknown as Response
}

function fakeClient(overrides: Partial<ILinkClient> = {}): ILinkClient {
  const client = {
    rawFetch: vi.fn(async () => fakeResponse({})),
    getUploadUrl: vi.fn(async () => ({ upload_full_url: 'https://cdn.example/upload' })),
    sendRawMessage: vi.fn(async (msg: unknown) => ({ msg })),
    ...overrides,
  }
  return client as unknown as ILinkClient
}

describe('downloadILinkMedia — 字节上限', () => {
  it('声明长度超限: 读取正文前拒绝,且不落盘', async () => {
    const dest = join(dir(), 'a.jpg')
    const client = fakeClient({
      rawFetch: vi.fn(async () =>
        fakeResponse({ declaredLength: WEIXIN_MAX_MEDIA_BYTES + 1 }),
      ),
    })
    await expect(
      downloadILinkMedia(client, { encryptQueryParam: 'E', destPath: dest }),
    ).rejects.toThrow('微信媒体下载超过上限')
    await expect(readFile(dest)).rejects.toThrow()
  })

  it('无声明长度但实际超限: 拒绝且不落盘', async () => {
    const dest = join(dir(), 'b.jpg')
    const client = fakeClient({
      rawFetch: vi.fn(async () =>
        fakeResponse({ body: Buffer.alloc(WEIXIN_MAX_MEDIA_BYTES + 16, 1) }),
      ),
    })
    await expect(
      downloadILinkMedia(client, { encryptQueryParam: 'E', destPath: dest }),
    ).rejects.toThrow('微信媒体下载超过上限')
    await expect(readFile(dest)).rejects.toThrow()
  })

  it('正常大小: 落盘并返回真实字节数(回归锚)', async () => {
    const dest = join(dir(), 'c.jpg')
    const body = Buffer.from('hello-weixin-media')
    const client = fakeClient({ rawFetch: vi.fn(async () => fakeResponse({ body })) })
    const r = await downloadILinkMedia(client, { encryptQueryParam: 'E', destPath: dest })
    expect(r.bytes).toBe(body.length)
    expect(readFileSync(dest).equals(body)).toBe(true)
  })

  it('带 AES 密钥: 走解密后再落盘', async () => {
    const dest = join(dir(), 'd.jpg')
    const plain = Buffer.from('decrypted-image-bytes')
    const keyB64 = generateRawAesKeyB64()
    const cipher = aesEcbEncrypt(plain, keyB64)
    const client = fakeClient({ rawFetch: vi.fn(async () => fakeResponse({ body: cipher })) })
    const r = await downloadILinkMedia(client, {
      encryptQueryParam: 'E',
      aesKey: keyB64,
      destPath: dest,
    })
    expect(r.bytes).toBe(plain.length)
    expect(readFileSync(dest).equals(plain)).toBe(true)
  })

  it('既无 enc 也无合法 URL: 立即报错(不发起请求)', async () => {
    const client = fakeClient()
    await expect(
      downloadILinkMedia(client, { url: 'ftp://x', destPath: join(dir(), 'e.jpg') }),
    ).rejects.toThrow('Cannot download media')
    expect(client.rawFetch).not.toHaveBeenCalled()
  })
})

describe('uploadILinkMedia — 字节上限', () => {
  it('文件超限: 读文件前拒绝,且不请求上传地址', async () => {
    const p = join(dir(), 'big.bin')
    // 不真的写 100MB: 用稀疏文件截到上限+1,stat 即可判定
    writeFileSync(p, Buffer.alloc(0))
    const { truncateSync } = await import('node:fs')
    truncateSync(p, WEIXIN_MAX_MEDIA_BYTES + 1)
    const client = fakeClient()
    await expect(uploadILinkMedia(client, p, WEIXIN_MEDIA_TYPE_IMAGE, 'u1')).rejects.toThrow(
      '微信媒体上传超过上限',
    )
    expect(client.getUploadUrl).not.toHaveBeenCalled()
  })

  it('正常文件: 上传成功并返回加密后的体积(回归锚)', async () => {
    const p = join(dir(), 'small.bin')
    const raw = Buffer.from('small-file')
    writeFileSync(p, raw)
    const client = fakeClient({
      // CDN 回写的加密参数放在响应头(x-encrypted-param)
      rawFetch: vi.fn(async () =>
        fakeResponse({ ok: true, headers: { 'x-encrypted-param': 'EQ-UPLOADED' } }),
      ),
    })
    const r = await uploadILinkMedia(client, p, WEIXIN_MEDIA_TYPE_IMAGE, 'u1')
    expect(r.filesize).toBeGreaterThanOrEqual(raw.length)
    expect(r.encryptQueryParam).toBe('EQ-UPLOADED')
    expect(r.aesKeyForMsg).toBeTruthy()
    expect(client.getUploadUrl).toHaveBeenCalled()
  })
})

describe('sendImageMessage — 前置条件', () => {
  it('缺 context_token 直接拒绝(不发请求)', async () => {
    const client = fakeClient()
    await expect(
      sendImageMessage(client, 'u1', join(dir(), 'x.jpg'), ''),
    ).rejects.toThrow('context_token')
    expect(client.getUploadUrl).not.toHaveBeenCalled()
  })
})
