// =============================================================
// batch 89 — 上传文件名截断必须保留扩展名且不劈代理对
// 缺陷: slice(0,120) 可砍掉 .xlsx(下游按扩展名分派失败),
// 截断点落在高代理上产生孤立代理项(乱码文件名)。
// 契约: 超长名保留扩展名;截断按码点边界;总长仍受 120 限制。
// =============================================================

import { describe, expect, it } from 'vitest'
import { sanitizeUploadFilename } from '../../src/main/services/webui/upload'

describe('sanitizeUploadFilename — 截断防呆', () => {
  it('超长中文名保留 .xlsx 扩展名', () => {
    const raw = `${'名'.repeat(130)}.xlsx`
    const out = sanitizeUploadFilename(raw)
    expect(out.endsWith('.xlsx')).toBe(true)
    expect([...out].length).toBeLessThanOrEqual(120)
  })

  it('截断点不落在代理对中间', () => {
    // 119 个 BMP 字符 + emoji(2 UTF-16 单元) → 第 120 单元恰是高代理
    const raw = `${'a'.repeat(119)}😀tail.txt`
    const out = sanitizeUploadFilename(raw)
    // 无孤立代理项
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out)).toBe(
      false,
    )
    expect(out.endsWith('.txt')).toBe(true)
  })

  it('短名不受影响(回归锚)', () => {
    expect(sanitizeUploadFilename('高一4班.xlsx')).toBe('高一4班.xlsx')
  })

  it('无扩展名超长名按码点截断', () => {
    const raw = '字'.repeat(200)
    const out = sanitizeUploadFilename(raw)
    expect([...out].length).toBeLessThanOrEqual(120)
    expect(out).toBe('字'.repeat(120))
  })

  it('超长扩展名不保留(防扩展名本身吃满预算)', () => {
    const raw = `file.${'x'.repeat(200)}`
    const out = sanitizeUploadFilename(raw)
    expect([...out].length).toBeLessThanOrEqual(120)
  })
})
