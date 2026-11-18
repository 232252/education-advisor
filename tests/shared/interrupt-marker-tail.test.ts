// batch 124 — hasInterruptMarker 全文扫描误判,错误文本被去重吞掉
// 模型正文合法提及"[中断]"(agent 向教师解释任务中断标记)时,
// 消费点据此跳过追加真实 LLM 错误提示。extractErrorTail 已改尾注定位
// (batch113),此函数同型未修。契约: 只认末尾尾注中的标记。

import { describe, expect, it } from 'vitest'
import { hasInterruptMarker } from '../../src/shared/agent-output-markers'

describe('hasInterruptMarker — 尾注定位', () => {
  it('正文引用标记字样不算中断(缺陷形态: 全文 includes 误判)', () => {
    expect(hasInterruptMarker('正文提到 [中断] 标记的用法,这是教学说明')).toBe(false)
  })

  it('正文中部标记后还有大量正文不算中断', () => {
    expect(hasInterruptMarker('前文\n[中断] 中部出现\n后续正常输出内容继续')).toBe(false)
  })

  it('末尾中断尾注照常识别(回归锚)', () => {
    expect(hasInterruptMarker('正常正文\n[中断] 用户中止')).toBe(true)
  })

  it('纯中断尾注照常识别(回归锚)', () => {
    expect(hasInterruptMarker('[中断] 429 quota')).toBe(true)
  })

  it('无标记返回 false(回归锚)', () => {
    expect(hasInterruptMarker('正常周报正文')).toBe(false)
    expect(hasInterruptMarker(null)).toBe(false)
    expect(hasInterruptMarker('')).toBe(false)
  })
})