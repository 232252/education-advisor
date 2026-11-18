// batch 120 — 上传文件名清洗顺序:百分号编码的 bidi/控制符绕过
// 先剥控制/bidi 后 decodeURIComponent,解码产物不再清洗 —
// evil%E2%80%AEgpj.exe 解码出 U+202E 直达产物,扩展名伪装防线被编码绕过。

import { describe, expect, it } from 'vitest'
import { sanitizeUploadFilename } from '../../src/main/services/webui/upload'

const hasBidiOrControl = (s: string) =>
  /[\u0000-\u001f\u202A-\u202E\u2066-\u2069\u200B-\u200F]/.test(s)

describe('sanitizeUploadFilename — 编码绕过', () => {
  it('百分号编码的 U+202E 解码后仍剥除(缺陷形态: 直达产物)', () => {
    const r = sanitizeUploadFilename('evil%E2%80%AEgpj.exe')
    expect(hasBidiOrControl(r)).toBe(false)
    expect(r).not.toContain('\u202E')
  })

  it('编码 NUL 同样剥除', () => {
    const r = sanitizeUploadFilename('a%00b.xlsx')
    expect(hasBidiOrControl(r)).toBe(false)
  })

  it('编码零宽字符同样剥除', () => {
    const r = sanitizeUploadFilename('a%E2%80%8Bb.xlsx')
    expect(hasBidiOrControl(r)).toBe(false)
  })

  it('裸 bidi 剥除行为不变(回归锚)', () => {
    const r = sanitizeUploadFilename('evil\u202Egpj.exe')
    expect(hasBidiOrControl(r)).toBe(false)
  })

  it('良性编码名照常解码(回归锚)', () => {
    expect(sanitizeUploadFilename('%E5%90%8D%E5%86%8C.xlsx')).toBe('名册.xlsx')
  })
})