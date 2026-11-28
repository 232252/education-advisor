// =============================================================
// attachment-store — 同秒同名附件不得互相覆盖
//
// 缺陷: 路径前缀仅秒级时间戳,批量收图(同秒同名)写同一路径,
// 先返回的 path 指向他人字节。契约: 每次落盘路径唯一。
// 另: 80 字符截断可能重新引入尾点(Windows 非法),须再清洗。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import {
  sanitizeFileName,
  writeAttachmentBytes,
} from '../../src/main/services/channels/runtime/attachment-store'

const tmpDir = path.join(fileTmpDir(), `attach-collision-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

afterAll(async () => {
  try {
    await fsp.rm(tmpDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

describe('writeAttachmentBytes — 唯一性', () => {
  it('同秒同名两次落盘:路径不同且字节各自完整', async () => {
    const a = await writeAttachmentBytes({
      bytes: Buffer.from('AAA'),
      fileName: 'photo.jpg',
      kind: 'image',
      dir: tmpDir,
    })
    const b = await writeAttachmentBytes({
      bytes: Buffer.from('BBB'),
      fileName: 'photo.jpg',
      kind: 'image',
      dir: tmpDir,
    })
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.saved.path).not.toBe(b.saved.path)
    expect((await fsp.readFile(a.saved.path)).toString()).toBe('AAA')
    expect((await fsp.readFile(b.saved.path)).toString()).toBe('BBB')
  })
})

describe('sanitizeFileName — 截断后仍合法', () => {
  it('截断到 80 字符后不得以点/空格结尾', () => {
    const long = `${'a'.repeat(79)}.jpg`
    const out = sanitizeFileName(long)
    expect(out.length).toBeLessThanOrEqual(80)
    expect(/[. ]$/.test(out)).toBe(false)
  })

  it('常规清洗行为不变', () => {
    expect(sanitizeFileName('a/b\\c:d.jpg')).toBe('a_b_c_d.jpg')
    expect(sanitizeFileName('...')).toBe('file')
    expect(sanitizeFileName('  ')).toBe('file')
  })
})