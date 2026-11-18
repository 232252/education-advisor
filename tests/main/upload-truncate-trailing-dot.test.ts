// batch 125 — 上传名截断重新引入尾点/尾空格
// 无扩展名/超长扩展名分支 truncateCodePoints(cleaned,120) 后未再剥尾点;
// 第 120 单元恰为 '.' 时输出以点结尾,Windows CreateFile 剥尾点 →
// 落盘名与返回 path 不一致,下游 read_excel/批改 ENOENT(batch100 同型)。

import { describe, expect, it } from 'vitest'
import { sanitizeUploadFilename } from '../../src/main/services/webui/upload'

describe('sanitizeUploadFilename — 截断后尾点', () => {
  it('截断边界恰为点时不得以点结尾(缺陷形态: 落盘名不一致)', () => {
    // 119 个 a + '. ' + 30 个 x:ext 长 32>16 走兜底,第 120 单元是 '.'
    const raw = 'a'.repeat(119) + '. ' + 'x'.repeat(30)
    const out = sanitizeUploadFilename(raw)
    expect(out.endsWith('.')).toBe(false)
    expect(/\s$/.test(out)).toBe(false)
  })

  it('截断边界恰为空格同样剥除', () => {
    const raw = 'b'.repeat(119) + ' ' + 'y'.repeat(30)
    const out = sanitizeUploadFilename(raw)
    expect(/\s$/.test(out)).toBe(false)
  })

  it('正常超长名保留扩展名(回归锚)', () => {
    const out = sanitizeUploadFilename('名'.repeat(200) + '.xlsx')
    expect(out.endsWith('.xlsx')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(120)
  })

  it('截断前尾点剥除行为不变(回归锚 batch100)', () => {
    expect(sanitizeUploadFilename('a.xlsx.')).toBe('a.xlsx')
  })
})