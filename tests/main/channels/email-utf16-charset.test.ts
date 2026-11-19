// batch 129 — MIME charset=utf-16 的 base64 中文邮件全乱码
// Node TextDecoder 无 'utf-16' 标签,decodeCharset 抛错回落 utf8,
// UTF-16LE 字节被当 UTF-8 解 → 乱码。修复: 归一 utf-16→utf-16le。

import { describe, expect, it } from 'vitest'
import { extractMimeText } from '../../../src/main/services/channels/adapters/email/mime-text'

function utf16leBase64(text: string): string {
  const buf = Buffer.from(text, 'utf16le')
  return buf.toString('base64')
}

describe('extractMimeText — utf-16 字符集', () => {
  it('charset=utf-16 base64 中文正文照常解码(缺陷形态: 乱码)', () => {
    const raw = [
      'Content-Type: text/plain; charset=utf-16',
      'Content-Transfer-Encoding: base64',
      '',
      utf16leBase64('你好世界，这是测试邮件'),
    ].join('\r\n')
    const text = extractMimeText(raw)
    expect(text).toContain('你好世界')
    expect(text).toContain('测试邮件')
  })

  it('charset=utf-16le 显式标签照常(回归锚)', () => {
    const raw = [
      'Content-Type: text/plain; charset=utf-16le',
      'Content-Transfer-Encoding: base64',
      '',
      utf16leBase64('显式标签'),
    ].join('\r\n')
    expect(extractMimeText(raw)).toContain('显式标签')
  })

  it('utf-8 base64 行为不变(回归锚)', () => {
    const raw = [
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('中文正文', 'utf8').toString('base64'),
    ].join('\r\n')
    expect(extractMimeText(raw)).toContain('中文正文')
  })
})