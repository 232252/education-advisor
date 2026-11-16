// =============================================================
// batch 81 — stripInvisibleUnicode 须剥软连字符 U+00AD(隐私/匹配)
// 函数注释明言剥"软连字符",但正则区间(200B-200F/2028-202F/2060-206F/
// FEFF/FFF9-FFFB)不含 U+00AD。含软连字符姓名绕过清洗 → 隐私脱敏名单
// 失配、成绩文件分裂。契约: U+00AD 与零宽字符同剥。
// =============================================================

import { describe, expect, it } from 'vitest'
import { stripInvisibleUnicode } from '../../src/main/utils/sanitize'

describe('stripInvisibleUnicode — 软连字符', () => {
  it('U+00AD 软连字符被剥离', () => {
    expect(stripInvisibleUnicode('a\u00ADb')).toBe('ab')
    expect(stripInvisibleUnicode('阿依\u00AD古丽')).toBe('阿依古丽')
  })

  it('首尾软连字符剥离后 trim', () => {
    expect(stripInvisibleUnicode('\u00ADabc\u00AD')).toBe('abc')
  })

  it('既有零宽/BOM 字符仍剥离(回归锚)', () => {
    expect(stripInvisibleUnicode('a\u200Bb')).toBe('ab')
    expect(stripInvisibleUnicode('\uFEFFabc')).toBe('abc')
    expect(stripInvisibleUnicode('a\u2060b')).toBe('ab')
  })

  it('正常文本不变(回归锚)', () => {
    expect(stripInvisibleUnicode('阿依·古丽')).toBe('阿依·古丽')
    expect(stripInvisibleUnicode(' 张三 ')).toBe('张三')
  })
})