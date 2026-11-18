// batch 113 — extractErrorTail 末尾裸标记不得吞掉前面的真实错误尾注
// 缺陷: '正文\n[中断] 429 quota\n[error]'(catch 追加空错误)→ lastIndexOf
// 取末尾裸 [error],afterMarker 为空返回 null,真实 429 尾注被忽略 →
// cron 配额熔断分类失灵。修复: 从后向前逐标记回退,取首个有实质内容的尾注。

import { describe, expect, it } from 'vitest'
import { extractErrorTail } from '../../src/shared/agent-output-markers'

describe('extractErrorTail — 裸标记回退', () => {
  it('末尾裸 [error] 不吞掉前面的 [中断] 429 尾注(缺陷形态: null)', () => {
    expect(extractErrorTail('正文\n[中断] 429 quota\n[error]')).toBe('[中断] 429 quota')
  })

  it('末尾裸 [中断] 回退到前面的 [LLM 错误] 尾注', () => {
    expect(extractErrorTail('正文\n[LLM 错误] invalid key\n[中断]  ')).toBe(
      '[LLM 错误] invalid key',
    )
  })

  it('多个裸标记全部回退后无内容 → null', () => {
    expect(extractErrorTail('正文\n[中断]\n[error]')).toBeNull()
  })

  it('最后一个标记有内容时仍取最后(回归锚)', () => {
    expect(extractErrorTail('正文\n[中断] first\n[error] second')).toBe('[error] second')
  })

  it('单一裸标记仍返回 null(回归锚)', () => {
    expect(extractErrorTail('正文\n[中断]   ')).toBeNull()
  })

  it('无标记返回 null(回归锚)', () => {
    expect(extractErrorTail('正常周报正文')).toBeNull()
  })
})