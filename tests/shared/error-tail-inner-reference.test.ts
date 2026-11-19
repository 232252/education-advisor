// batch 127 — extractErrorTail 尾注内容扫描未行首锚定
// 检测已锚定(batch126),但取尾注内容时 rest.indexOf(m) 不锚定:
// 真实尾注 '[中断] 详见 [error] 日志 429' 在行中引用处被截断,
// 返回 '[中断] 详见','429' 丢失致配额熔断分类失灵。

import { describe, expect, it } from 'vitest'
import { extractErrorTail } from '../../src/shared/agent-output-markers'

describe('extractErrorTail — 尾注内行中引用不截断', () => {
  it('尾注内行中引用其他标记保留完整内容(缺陷形态: 截断丢 429)', () => {
    expect(extractErrorTail('正文\n[中断] 详见 [error] 日志 429')).toBe(
      '[中断] 详见 [error] 日志 429',
    )
  })

  it('尾注内行中引用 [中断] 同样保留', () => {
    expect(extractErrorTail('正文\n[LLM 错误] 参见 [中断] 说明 quota')).toBe(
      '[LLM 错误] 参见 [中断] 说明 quota',
    )
  })

  it('下一行行首真实标记仍截断(回归锚)', () => {
    expect(extractErrorTail('正文\n[中断] first\n[error] second')).toBe('[error] second')
  })

  it('裸标记回退行为不变(回归锚 batch113)', () => {
    expect(extractErrorTail('正文\n[中断] 429 quota\n[error]')).toBe('[中断] 429 quota')
  })
})