// batch 117 — IM 命令回复截断劈代理对
// router.truncate text.slice(0,1800) 裸 slice,EAA 输出第 1800 单元恰为
// 高代理时回复乱码。同域 feishu alerts 已收口 truncateUtf16Safe,此处漏网。
// formatEAA 未导出,经 createDefaultRouter().dispatch('/dashboard') 触达。

import { describe, expect, it } from 'vitest'
import { createDefaultRouter } from '../../src/main/services/channels/runtime/command/router'

const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

function ctxWithData(data: string) {
  return {
    runEAA: async () => ({ success: true, data }),
    listAgents: () => [],
    runAgent: async () => '',
  } as never
}

describe('命令回复截断 — 码点安全', () => {
  it('第 1800 单元恰为高代理时不产出孤立代理(缺陷形态: 劈 emoji)', async () => {
    const router = createDefaultRouter()
    const data = 'a'.repeat(1799) + '😀'.repeat(50)
    const text = (await router.dispatch('/dashboard', ctxWithData(data)))!
    expect(text).toContain('已截断')
    expect(hasLoneSurrogate(text)).toBe(false)
  })

  it('BMP 长文本截断行为不变(回归锚)', async () => {
    const router = createDefaultRouter()
    const text = (await router.dispatch('/dashboard', ctxWithData('y'.repeat(3000))))!
    expect(text).toContain('已截断')
    expect(hasLoneSurrogate(text)).toBe(false)
  })

  it('短文本原样(回归锚)', async () => {
    const router = createDefaultRouter()
    expect(await router.dispatch('/dashboard', ctxWithData('正常输出'))).toBe('正常输出')
  })
})