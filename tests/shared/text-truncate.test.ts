// =============================================================
// batch 96 — 共享码点安全截断(UTF-16 单元预算,不劈代理对)
// clipMarkText(批语 160)/sanitizeFileName(附件名 80)原 slice
// 可把 emoji 劈成孤立高代理 → 打印乱码/文件名损坏。
// 契约: 截断点落在高代理上时回退一格;不超预算;不超原串长度。
//
// batch 205 — 同一模块补 UTF-8 字节预算的截断。文件系统的文件名上限
// Windows 数 UTF-16 单元(255),Linux / 多数 macOS 文件系统数 UTF-8 字节(255):
// 120 个汉字是 120 单元却是 360 字节,Linux 上 copyFile 直接 ENAMETOOLONG。
// =============================================================

import { describe, expect, it } from 'vitest'
import { truncateUtf16Safe, truncateUtf8Safe, utf8ByteLength } from '../../src/shared/text-truncate'

const LONE_HIGH = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/
const LONE_LOW = /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('truncateUtf16Safe', () => {
  it('不超预算长度时原样返回', () => {
    expect(truncateUtf16Safe('abc', 10)).toBe('abc')
    expect(truncateUtf16Safe('😀', 2)).toBe('😀')
  })

  it('截断点恰为高代理时回退一格,不留孤立代理', () => {
    // 'a'×158 + emoji(2 单元): slice(0,159) 会劈开 emoji
    const s = `${'a'.repeat(158)}😀tail`
    const out = truncateUtf16Safe(s, 159)
    expect(out).toBe('a'.repeat(158))
    expect(LONE_HIGH.test(out)).toBe(false)
    expect(LONE_LOW.test(out)).toBe(false)
  })

  it('截断点落在完整 emoji 之后则保留', () => {
    const s = `${'a'.repeat(158)}😀tail`
    expect(truncateUtf16Safe(s, 160)).toBe(`${'a'.repeat(158)}😀`)
  })

  it('max 为 0/负数返回空串(防呆)', () => {
    expect(truncateUtf16Safe('abc', 0)).toBe('')
    expect(truncateUtf16Safe('abc', -3)).toBe('')
  })
})

describe('utf8ByteLength / truncateUtf8Safe', () => {
  it('按 UTF-8 字节数计:ASCII 1、汉字 3、emoji 4(与 Buffer.byteLength 一致)', () => {
    const samples = ['abc', '名'.repeat(3), '😀tail', 'a名😀.jpg', '', 'éüñ']
    for (const s of samples) expect(utf8ByteLength(s)).toBe(Buffer.byteLength(s, 'utf8'))
  })

  it('不超预算时原样返回', () => {
    expect(truncateUtf8Safe('名'.repeat(3), 9)).toBe('名'.repeat(3))
    expect(truncateUtf8Safe('😀', 4)).toBe('😀')
  })

  it('按字节预算截断,不劈码点:下一个码点放不下就整个不要', () => {
    // '名' 3 字节:预算 10 → 3 个汉字(9 字节),第 4 个放不下
    expect(truncateUtf8Safe('名'.repeat(100), 10)).toBe('名'.repeat(3))
    // 'aaa'(3) + 😀(4):预算 6 时 emoji 放不下,预算 7 时保留
    expect(truncateUtf8Safe('aaa😀b', 6)).toBe('aaa')
    expect(truncateUtf8Safe('aaa😀b', 7)).toBe('aaa😀')
    expect(LONE_HIGH.test(truncateUtf8Safe('aaa😀b', 6))).toBe(false)
    expect(LONE_LOW.test(truncateUtf8Safe('aaa😀b', 6))).toBe(false)
  })

  it('任意预算下结果都不超预算、不超原串、不带孤立代理', () => {
    const mixed = `${'a'.repeat(5)}名😀é${'字'.repeat(4)}\u{1F600}b.pdf`
    for (let budget = 0; budget <= utf8ByteLength(mixed) + 2; budget++) {
      const out = truncateUtf8Safe(mixed, budget)
      expect(utf8ByteLength(out)).toBeLessThanOrEqual(budget)
      expect(mixed.startsWith(out)).toBe(true)
      expect(LONE_HIGH.test(out)).toBe(false)
      expect(LONE_LOW.test(out)).toBe(false)
    }
  })

  it('max 为 0/负数/NaN 返回空串(防呆)', () => {
    expect(truncateUtf8Safe('abc', 0)).toBe('')
    expect(truncateUtf8Safe('abc', -3)).toBe('')
    expect(truncateUtf8Safe('abc', Number.NaN)).toBe('')
  })
})