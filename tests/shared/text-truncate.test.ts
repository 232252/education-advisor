// =============================================================
// batch 96 — 共享码点安全截断(UTF-16 单元预算,不劈代理对)
// clipMarkText(批语 160)/sanitizeFileName(附件名 80)原 slice
// 可把 emoji 劈成孤立高代理 → 打印乱码/文件名损坏。
// 契约: 截断点落在高代理上时回退一格;不超预算;不超原串长度。
// =============================================================

import { describe, expect, it } from 'vitest'
import { truncateUtf16Safe } from '../../src/shared/text-truncate'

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