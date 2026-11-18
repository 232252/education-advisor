// batch 117 — truncateForResult 截断劈代理对且分页锚点落代理对中间
// content.slice(offset, offset+20000) 裸 slice,边界恰为 emoji 时本页尾部
// 孤立高代理,next 指向低代理 → 续读页开头又是孤立低代理,两页都乱码进 LLM。

import { describe, expect, it } from 'vitest'
import { MAX_TOOL_RESULT_CHARS, truncateForResult } from '../../src/main/services/files/shared'

const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

/** 从截断回执提取续读 offset */
function nextOffsetOf(result: string): number {
  const m = result.match(/offset=(\d+)/)
  return m ? Number(m[1]) : -1
}

describe('truncateForResult — 码点边界', () => {
  it('截断边界恰为高代理时整对留给下页,两页无孤立代理', () => {
    // 第 20000 单元(下标 19999)是高代理: 19999 个 'a' + emoji
    const content = 'a'.repeat(MAX_TOOL_RESULT_CHARS - 1) + '😀' + 'b'.repeat(50)
    const page1 = truncateForResult(content, 0)
    expect(hasLoneSurrogate(page1)).toBe(false)
    const next = nextOffsetOf(page1)
    expect(next).toBe(MAX_TOOL_RESULT_CHARS - 1) // 回退一格,emoji 整体留到下页
    const page2 = truncateForResult(content, next)
    expect(hasLoneSurrogate(page2)).toBe(false)
    expect(page2).toContain('😀')
  })

  it('两页正文拼接还原原文(分页锚点不劈字)', () => {
    const content = 'a'.repeat(MAX_TOOL_RESULT_CHARS - 1) + '😀'.repeat(30)
    const page1 = truncateForResult(content, 0)
    const next = nextOffsetOf(page1)
    const body1 = page1.split('\n\n[已截断]')[0]
    const page2 = truncateForResult(content, next)
    const body2 = page2.split('\n\n[分页]')[0]
    expect(body1 + body2).toBe(content)
  })

  it('BMP 文本截断行为不变(回归锚)', () => {
    const content = '长'.repeat(MAX_TOOL_RESULT_CHARS + 100)
    const page1 = truncateForResult(content, 0)
    expect(page1).toContain('已截断')
    expect(nextOffsetOf(page1)).toBe(MAX_TOOL_RESULT_CHARS)
    expect(hasLoneSurrogate(page1)).toBe(false)
  })

  it('未超限原样返回(回归锚)', () => {
    expect(truncateForResult('短文本', 0)).toBe('短文本')
  })
})