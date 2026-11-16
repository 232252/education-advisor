// =============================================================
// batch 74 — Markdown 分块围栏闭合须校验行尾空白(CommonMark)
// 缺陷: fenceMarkerOf 只匹配行首 ```/~~~,闭合判定不查"行内其余部分
// 为空白"。代码块内部出现 ```js(如周报嵌 Markdown 教程/代码示例)
// 被误判闭合 → 后续真实代码行被视为可切点,块从代码块中间切开,
// 两段各自渲染错乱。契约: 带 info string 的围栏行不算闭合。
// =============================================================

import { describe, expect, it } from 'vitest'
import { splitMarkdownForLazyRender } from '../../../../src/renderer/pages/Reports/lib/markdown-chunks'

/** 统计一段文本里未闭合围栏的净开闭(按 CommonMark: 闭合行须无 info string) */
function fenceBalance(text: string): number {
  let open: { char: string; len: number } | null = null
  let balance = 0
  for (const line of text.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!m) continue
    const marker = { char: m[1][0], len: m[1].length }
    const rest = m[2]
    if (open) {
      // 闭合: 同字符、长度≥开头、行内其余为空白
      if (marker.char === open.char && marker.len >= open.len && /^\s*$/.test(rest)) {
        open = null
        balance--
      }
    } else {
      open = marker
      balance++
    }
  }
  return balance
}

describe('splitMarkdownForLazyRender — 围栏闭合行尾空白校验', () => {
  it('代码块内含 ```js 行不得被误判闭合而切开', () => {
    // 外层 ``` 围栏,内部一行 ```python(带 info string,非闭合)+大量代码行。
    // 缺陷: ```python 被当闭合 → 其后代码行成可切点 → 块从代码块中间切开。
    const innerCode = Array.from({ length: 400 }, (_, i) => `    print("line ${i}")`).join('\n')
    const doc = [
      '# 报告标题',
      '',
      '前言段落。'.repeat(50),
      '',
      '```',
      '下面是嵌套示例:',
      '```python',
      innerCode,
      '```',
      '',
      '结尾段落。'.repeat(50),
    ].join('\n')
    expect(doc.length).toBeGreaterThan(8000)

    const chunks = splitMarkdownForLazyRender(doc, 8000)
    expect(chunks.length).toBeGreaterThan(1)
    // 每个块自身的围栏必须开闭平衡(不得从代码块中间切开)
    for (const chunk of chunks) {
      expect(fenceBalance(chunk)).toBe(0)
    }
    // 拼接后与原文一致
    expect(chunks.join('\n')).toBe(doc)
  })

  it('裸 ``` 闭合行正常生效(回归锚)', () => {
    const code = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n')
    const doc = ['```', code, '```', '', '尾部。'.repeat(200)].join('\n')
    const chunks = splitMarkdownForLazyRender(doc, 8000)
    for (const chunk of chunks) {
      expect(fenceBalance(chunk)).toBe(0)
    }
    expect(chunks.join('\n')).toBe(doc)
  })

  it('~~~ 围栏带 info string 同样不误判闭合', () => {
    const innerCode = Array.from({ length: 400 }, (_, i) => `code ${i}`).join('\n')
    const doc = ['~~~', '~~~js', innerCode, '~~~', '', '尾。'.repeat(200)].join('\n')
    const chunks = splitMarkdownForLazyRender(doc, 8000)
    for (const chunk of chunks) {
      expect(fenceBalance(chunk)).toBe(0)
    }
    expect(chunks.join('\n')).toBe(doc)
  })
})