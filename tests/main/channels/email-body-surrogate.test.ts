// batch 137 — 邮件正文截断劈代理对
// extractMimeText 裸 text.slice(0,8000) 按 UTF-16 截断,截断点恰为高代理时
// 产生孤立代理项进入 Agent prompt/JSON 乱码。全仓库已收口 truncateUtf16Safe
// (text-truncate 头注"新代码一律用本函数"),此处漏网。

import { describe, expect, it } from 'vitest'
import { extractMimeText } from '../../../src/main/services/channels/adapters/email/mime-text'

const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

describe('extractMimeText — 截断码点安全', () => {
  it('截断边界恰为高代理时整对丢弃(缺陷形态: 孤立代理)', () => {
    // 7999 个 a + emoji:第 8000 单元(下标 7999)是高代理
    const body = 'a'.repeat(7999) + '😀'.repeat(30)
    const raw = `Content-Type: text/plain; charset=utf-8\r\n\r\n${body}`
    const text = extractMimeText(raw)
    expect(text.length).toBeLessThanOrEqual(8000)
    expect(hasLoneSurrogate(text)).toBe(false)
    expect(/[\uD800-\uDBFF]$/.test(text)).toBe(false)
  })

  it('回落原文截断同样码点安全(异常路径)', () => {
    // 构造触发异常回落的畸形输入,正文含 emoji 边界
    const body = 'b'.repeat(7999) + '😀'.repeat(30)
    const text = extractMimeText(body)
    expect(hasLoneSurrogate(text)).toBe(false)
  })

  it('BMP 长文本截断行为不变(回归锚)', () => {
    const body = '长'.repeat(9000)
    const raw = `Content-Type: text/plain; charset=utf-8\r\n\r\n${body}`
    const text = extractMimeText(raw)
    expect(text.length).toBe(8000)
    expect(hasLoneSurrogate(text)).toBe(false)
  })

  it('短文本原样(回归锚)', () => {
    // base64 编码构造 — 无 CTE 的裸 Unicode 串走 batch76 latin1 还原路径
    // (生产入站按 latin1 保字节),JS 测试串直接传会乱码,非截断缺陷。
    const b64 = Buffer.from('短正文', 'utf8').toString('base64')
    const raw = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64}`
    expect(extractMimeText(raw)).toBe('短正文')
  })
})