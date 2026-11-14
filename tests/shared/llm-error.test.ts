// =============================================================
// formatLlmError — 裸 JSON 错误体(indexOf('{')===0)不得漏提取
// 旧实现 jsonStart > 0 跳过索引 0,provider 直返裸 JSON 时原样
// 返回整段 JSON,额度类提示也不附加。
// =============================================================

import { describe, expect, it } from 'vitest'
import { formatLlmError } from '../../src/shared/llm-error'

describe('formatLlmError', () => {
  it('裸 JSON 错误体提取 message', () => {
    const out = formatLlmError('{"error":{"message":"invalid request"}}')
    expect(out).toBe('invalid request')
  })

  it('裸 JSON 额度错误提取 message 并附加充值引导', () => {
    const out = formatLlmError('{"error":{"message":"quota exceeded"}}')
    expect(out).toContain('quota exceeded')
    expect(out).toContain('API 额度不足')
  })

  it('带前缀的 JSON 错误体仍正常提取', () => {
    const out = formatLlmError('429 {"error":{"message":"rate limited"}}')
    expect(out).toBe('rate limited')
  })

  it('顶层 message 字段也能提取', () => {
    expect(formatLlmError('{"message":"boom"}')).toBe('boom')
  })

  it('非 JSON 错误原样返回', () => {
    expect(formatLlmError('network timeout')).toBe('network timeout')
  })
})