// batch 126 — extractErrorTail 未做行首锚定,正文引用标记被当错误尾注
// batch124 已给 hasInterruptMarker 加末行行首锚定,本函数漏网:
// 模型正文行中合法提及 [error] 429 quota(周报解释日志格式)且无真实尾注时
// 返回非 null,cron 退化路径据此误判配额失败连续熔断停摆。

import { describe, expect, it } from 'vitest'
import { extractErrorTail } from '../../src/shared/agent-output-markers'

describe('extractErrorTail — 行首锚定', () => {
  it('正文行中引用标记不算尾注(缺陷形态: 返回伪尾注)', () => {
    expect(extractErrorTail('周报\n说明: 日志出现 [error] 429 quota 即配额耗尽')).toBeNull()
  })

  it('正文行中引用 [中断] 同样不算', () => {
    expect(extractErrorTail('教学说明\n任务被 [中断] 标记时会停止执行')).toBeNull()
  })

  it('行首真实尾注照常提取(回归锚)', () => {
    expect(extractErrorTail('正文\n[error] 429 quota')).toBe('[error] 429 quota')
    expect(extractErrorTail('正文\n[中断] 用户中止')).toBe('[中断] 用户中止')
  })

  it('缩进尾注容忍(回归锚)', () => {
    expect(extractErrorTail('正文\n  [LLM 错误] invalid key')).toBe('[LLM 错误] invalid key')
  })

  it('裸标记回退行为不变(回归锚 batch113)', () => {
    expect(extractErrorTail('正文\n[中断] 429 quota\n[error]')).toBe('[中断] 429 quota')
    expect(extractErrorTail('正文\n[中断]\n[error]')).toBeNull()
  })
})