// batch 132 — hasInterruptMarker 不认叠加尾注,与 extractErrorTail 口径背离
// 只看最后一个非空行是否以 [中断] 开头;'正文\n[中断] 429 quota\n[error] xxx'
// 返回 false。extractErrorTail(batch113)明确把该形态当真实尾注处理,
// 消费点据此去重 → 错误文本被二次追加。

import { describe, expect, it } from 'vitest'
import { hasInterruptMarker } from '../../src/shared/agent-output-markers'

describe('hasInterruptMarker — 叠加尾注', () => {
  it('[中断] 后追加 [error] 尾注仍识别(缺陷形态: false 二次追加)', () => {
    expect(hasInterruptMarker('正文\n[中断] 429 quota\n[error] xxx')).toBe(true)
  })

  it('[中断] 后追加裸 [error] 同样识别(batch113 真实形态)', () => {
    expect(hasInterruptMarker('正文\n[中断] 429 quota\n[error]')).toBe(true)
  })

  it('[中断] 后追加 [LLM 错误] 同样识别', () => {
    expect(hasInterruptMarker('正文\n[中断] 用户中止\n[LLM 错误] invalid key')).toBe(true)
  })

  it('纯 [error] 尾注不算中断(回归锚)', () => {
    expect(hasInterruptMarker('正文\n[error] xxx')).toBe(false)
  })

  it('正文行中引用不算中断(回归锚 batch124)', () => {
    expect(hasInterruptMarker('正文提到 [中断] 标记的用法')).toBe(false)
  })

  it('单 [中断] 尾注照常(回归锚)', () => {
    expect(hasInterruptMarker('正文\n[中断] 用户中止')).toBe(true)
  })
})