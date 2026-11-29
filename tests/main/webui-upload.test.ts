// =============================================================
// WebUI 上传落盘 — 文件名清洗 / 大小上限 / 边收边写盘 / 路径不逃出暂存目录 / 并发与清理
// =============================================================

import { afterEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import {
  MAX_CONCURRENT_UPLOADS,
  MAX_UPLOAD_BYTES,
  UPLOAD_RETENTION_DAYS,
  createUploadPruner,
  createUploadSlots,
  receiveUpload,
  sanitizeUploadFilename,
} from '../../src/main/services/webui/upload'

function reqWith(body: Buffer, headers: Record<string, string>): IncomingMessage {
  const r = Readable.from(body.length > 0 ? [body] : []) as IncomingMessage
  r.headers = headers
  r.resume = Readable.prototype.resume
  return r
}

/** 手动推进的请求体:推一段、停一停,用来观察「没收完」时的落盘状态 */
function slowReq(headers: Record<string, string>): IncomingMessage {
  const r = new Readable({ read() {} }) as unknown as IncomingMessage
  r.headers = headers
  return r
}

const madeDirs: string[] = []

async function uploadsDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ea-up-'))
  madeDirs.push(dir)
  return dir
}

async function waitFor(check: () => Promise<boolean>, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('condition not met in time')
}

async function namesIn(dir: string): Promise<string[]> {
  return (await fsp.readdir(dir)).sort()
}

/** 把文件修改时间拨到 retention 之前一天 */
async function ageFile(file: string, days: number): Promise<void> {
  const old = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  await fsp.utimes(file, old, old)
}

afterEach(async () => {
  for (const dir of madeDirs.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

describe('sanitizeUploadFilename', () => {
  it('去掉路径段,只留文件名', () => {
    expect(sanitizeUploadFilename('../../etc/passwd')).toBe('etcpasswd')
    // Windows 上 path.basename 会吃掉盘符,所以 C:\Windows\a.xlsx → Windowsa.xlsx
    expect(sanitizeUploadFilename('C:\\Windows\\a.xlsx')).not.toMatch(/[/\\]/)
    expect(sanitizeUploadFilename('C:\\Windows\\a.xlsx')).toMatch(/\.xlsx$/)
  })

  it('空、点、点点都落到 upload.bin', () => {
    expect(sanitizeUploadFilename('')).toBe('upload.bin')
    expect(sanitizeUploadFilename('..')).toBe('upload.bin')
    expect(sanitizeUploadFilename('.')).toBe('upload.bin')
  })

  it('保留中文花名册文件名', () => {
    expect(sanitizeUploadFilename('高一4班.xlsx')).toBe('高一4班.xlsx')
  })

  it('decodeURIComponent 一次', () => {
    expect(sanitizeUploadFilename(encodeURIComponent('notes.txt'))).toBe('notes.txt')
  })
})

describe('receiveUpload 流式落盘', () => {
  it('POST 正文落盘,文件名带时间戳前缀,穿越文件名被清洗', async () => {
    const dir = await uploadsDir()
    const result = await receiveUpload(
      reqWith(Buffer.from('hello'), {
        'content-length': '5',
        'x-filename': encodeURIComponent('../evil.txt'),
      }),
      dir,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.name).toBe('evil.txt')
      expect(result.size).toBe(5)
      expect(path.dirname(result.path)).toBe(dir)
      expect(path.basename(result.path)).toMatch(/^\d+-[a-f0-9]{8}-evil\.txt$/)
      expect(await fsp.readFile(result.path, 'utf8')).toBe('hello')
    }
    // 收完只剩正式文件,半截文件不留
    expect(await namesIn(dir)).toEqual([path.basename(result.ok ? result.path : '')])
  })

  it('边收边写:没收完时目录里只有已收到的半截文件,收完才换成正式文件', async () => {
    const dir = await uploadsDir()
    const req = slowReq({ 'x-filename': 'roster.xlsx' })
    const pending = receiveUpload(req, dir)
    ;(req as unknown as Readable).push(Buffer.from('alpha'))
    await waitFor(async () => {
      const parts = (await namesIn(dir)).filter((n) => n.startsWith('.part-'))
      return parts.length === 1 && (await fsp.readFile(path.join(dir, parts[0] ?? ''))).length === 5
    })
    expect((await namesIn(dir)).filter((n) => !n.startsWith('.part-'))).toEqual([])
    ;(req as unknown as Readable).push(Buffer.from('-beta'))
    ;(req as unknown as Readable).push(null)
    const result = await pending
    expect(result).toMatchObject({ ok: true, name: 'roster.xlsx', size: 10 })
    const names = await namesIn(dir)
    expect(names).toHaveLength(1)
    expect(names[0]).toMatch(/^\d+-[a-f0-9]{8}-roster\.xlsx$/)
    expect(await fsp.readFile(path.join(dir, names[0] ?? ''), 'utf8')).toBe('alpha-beta')
  })

  it('上传上限为 200MB(对齐 zip 导入总量口径);暂存文件保留 7 天(与渠道附件同口径)', () => {
    expect(MAX_UPLOAD_BYTES).toBe(200 * 1024 * 1024)
    expect(UPLOAD_RETENTION_DAYS).toBe(7)
    expect(MAX_CONCURRENT_UPLOADS).toBe(4)
  })

  it('Content-Length 超过上限 → 413,不读正文', async () => {
    const dir = await uploadsDir()
    let read = false
    const req = reqWith(Buffer.alloc(0), {
      'content-length': String(MAX_UPLOAD_BYTES + 1),
      'x-filename': 'big.bin',
    })
    req.on('data', () => {
      read = true
    })
    const result = await receiveUpload(req, dir)
    expect(result).toMatchObject({ ok: false, status: 413 })
    expect(read).toBe(false)
  })

  it('Content-Length 没说真话:实际字节超过上限 → 413 且不留下半截文件', async () => {
    const dir = await uploadsDir()
    const result = await receiveUpload(
      reqWith(Buffer.alloc(4096, 0x61), { 'content-length': '100', 'x-filename': 'sneaky.bin' }),
      dir,
      { maxBytes: 1024 },
    )
    expect(result).toMatchObject({ ok: false, status: 413 })
    expect(await namesIn(dir)).toEqual([])
  })

  it('正向边界: content-length=MAX_UPLOAD_BYTES-1 + 小正文放行', async () => {
    const dir = await uploadsDir()
    const result = await receiveUpload(
      reqWith(Buffer.from('small-body'), {
        'content-length': String(MAX_UPLOAD_BYTES - 1),
        'x-filename': 'scan-bundle.pdf',
      }),
      dir,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.name).toBe('scan-bundle.pdf')
      expect(result.size).toBe(10)
      expect(await fsp.readFile(result.path, 'utf8')).toBe('small-body')
    }
  })

  it('空正文 → 400,不留下文件', async () => {
    const dir = await uploadsDir()
    const result = await receiveUpload(reqWith(Buffer.alloc(0), { 'content-length': '0' }), dir)
    expect(result).toMatchObject({ ok: false, status: 400 })
    expect(await namesIn(dir)).toEqual([])
  })

  // 防呆: 客户端中止(只发 close/aborted,无 end/error)时 Promise 永不落定,
  // 请求挂起泄漏。必须在 close 时拒绝回 400。流式落盘后还要保证半截文件被删掉。
  it('客户端中止(close 无 end) → 400 且不挂起、不留下半截文件', async () => {
    const dir = await uploadsDir()
    const r = new Readable({ read() {} }) as unknown as IncomingMessage
    r.headers = { 'content-length': '100', 'x-filename': 'partial.bin' }
    const pending = receiveUpload(r, dir)
    // 推一半数据后中止:只触发 close,不发 end/error
    ;(r as unknown as Readable).push(Buffer.from('half'))
    await waitFor(async () => (await namesIn(dir)).length === 1)
    process.nextTick(() => {
      ;(r as unknown as Readable).emit('close')
    })
    const result = await Promise.race([
      pending,
      new Promise((_, rej) => setTimeout(() => rej(new Error('upload promise hung')), 2000)),
    ])
    expect(result).toMatchObject({ ok: false, status: 400 })
    await waitFor(async () => (await namesIn(dir)).length === 0)
  })

  it('暂存目录建不出来(路径是个文件) → 抛错,由网关回 500', async () => {
    const dir = await uploadsDir()
    const blocker = path.join(dir, 'not-a-dir')
    await fsp.writeFile(blocker, 'x')
    await expect(
      receiveUpload(reqWith(Buffer.from('hello'), { 'content-length': '5' }), blocker),
    ).rejects.toThrow()
  })
})

describe('createUploadSlots — 同时在收的上传有上限', () => {
  it('到上限就不再放行,释放后恢复', () => {
    const slots = createUploadSlots(2)
    expect(slots.tryAcquire()).toBe(true)
    expect(slots.tryAcquire()).toBe(true)
    expect(slots.tryAcquire()).toBe(false)
    slots.release()
    expect(slots.tryAcquire()).toBe(true)
  })

  it('默认上限 4;多释放不会把计数放成负数', () => {
    const slots = createUploadSlots()
    for (let i = 0; i < MAX_CONCURRENT_UPLOADS; i++) expect(slots.tryAcquire()).toBe(true)
    expect(slots.tryAcquire()).toBe(false)
    slots.release()
    slots.release()
    slots.release()
    slots.release()
    slots.release()
    slots.release()
    expect(slots.tryAcquire()).toBe(true)
    expect(slots.tryAcquire()).toBe(true)
    expect(slots.tryAcquire()).toBe(true)
    expect(slots.tryAcquire()).toBe(true)
    expect(slots.tryAcquire()).toBe(false)
  })
})

describe('createUploadPruner — 暂存目录按修改时间清理', () => {
  async function seed(dir: string): Promise<void> {
    await fsp.mkdir(path.join(dir, 'nested'), { recursive: true })
    await fsp.writeFile(path.join(dir, 'old.bin'), 'old')
    await fsp.writeFile(path.join(dir, 'fresh.bin'), 'fresh')
    await fsp.writeFile(path.join(dir, 'old-cert.pem'), 'cert')
    await fsp.writeFile(path.join(dir, '.part-orphan'), 'half')
    await fsp.writeFile(path.join(dir, 'nested', 'old.bin'), 'nested')
    await ageFile(path.join(dir, 'old.bin'), UPLOAD_RETENTION_DAYS + 1)
    await ageFile(path.join(dir, 'old-cert.pem'), UPLOAD_RETENTION_DAYS + 1)
    await ageFile(path.join(dir, '.part-orphan'), UPLOAD_RETENTION_DAYS + 1)
    await ageFile(path.join(dir, 'nested', 'old.bin'), UPLOAD_RETENTION_DAYS + 1)
  }

  it('只删过期的普通文件;新文件、子目录、保留名单里的不动', async () => {
    const dir = await uploadsDir()
    await seed(dir)
    const keep = path.join(dir, 'old-cert.pem')
    await createUploadPruner(dir, 0).sweep([keep], true)
    // 过期的半截文件(.part-orphan)与过期普通文件一起清掉;保留名单里的旧文件留着
    expect(await namesIn(dir)).toEqual(['fresh.bin', 'nested', 'old-cert.pem'])
  })

  it('过期的半截文件也一并清掉', async () => {
    const dir = await uploadsDir()
    await fsp.writeFile(path.join(dir, '.part-orphan'), 'half')
    await ageFile(path.join(dir, '.part-orphan'), UPLOAD_RETENTION_DAYS + 1)
    await createUploadPruner(dir, 0).sweep([], true)
    expect(await namesIn(dir)).toEqual([])
  })

  it('按间隔清理:间隔内的扫描直接跳过,强制扫描照常', async () => {
    const dir = await uploadsDir()
    const pruner = createUploadPruner(dir, 60 * 60 * 1000)
    await fsp.writeFile(path.join(dir, 'a.bin'), 'a')
    await ageFile(path.join(dir, 'a.bin'), UPLOAD_RETENTION_DAYS + 1)
    await pruner.sweep([], true)
    expect(await namesIn(dir)).toEqual([])
    // 刚扫过:间隔内再来的过期文件这一次不动
    await fsp.writeFile(path.join(dir, 'b.bin'), 'b')
    await ageFile(path.join(dir, 'b.bin'), UPLOAD_RETENTION_DAYS + 1)
    await pruner.sweep()
    expect(await namesIn(dir)).toEqual(['b.bin'])
    await pruner.sweep()
    expect(await namesIn(dir)).toEqual(['b.bin'])
    await pruner.sweep([], true)
    expect(await namesIn(dir)).toEqual([])
  })

  it('目录不存在时什么都不做', async () => {
    const dir = await uploadsDir()
    await createUploadPruner(path.join(dir, 'missing'), 0).sweep([], true)
    expect(await namesIn(dir)).toEqual([])
  })
})
