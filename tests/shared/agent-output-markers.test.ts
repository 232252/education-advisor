// =============================================================
// batch 90 — agent-output-markers 单一来源(标记常量 + 错误尾注提取)
// 此前「部分输出 + 错误」的尾注标记以字面量散落在 3 个产生点
// (main/services/agent/execution.ts)与 2 个消费点(渲染层去重、
// cron 失败分类),任一处改动即静默失配。收口后本模块锁定契约:
// extractErrorTail 只取最后一个标记之后的内容,正文里的方括号文本
// 与配额子串都不被误当错误。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  ERROR_MARKERS,
  extractErrorTail,
  hasInterruptMarker,
  MARKER_CATCH_ERROR,
  MARKER_INTERRUPTED,
  MARKER_LLM_ERROR,
} from '../../src/shared/agent-output-markers'

describe('标记常量', () => {
  it('三个标记互不相同且都被 ERROR_MARKERS 收录', () => {
    expect(new Set([MARKER_INTERRUPTED, MARKER_LLM_ERROR, MARKER_CATCH_ERROR]).size).toBe(3)
    for (const m of [MARKER_INTERRUPTED, MARKER_LLM_ERROR, MARKER_CATCH_ERROR]) {
      expect(ERROR_MARKERS).toContain(m)
    }
  })
})

describe('extractErrorTail — 精确提取错误尾注', () => {
  it('中断标记: 取正文之后的错误', () => {
    expect(extractErrorTail('本周报告正文\n\n[中断] HTTP 429 Too Many Requests')).toBe(
      '[中断] HTTP 429 Too Many Requests',
    )
  })

  it('LLM 错误标记', () => {
    expect(extractErrorTail('[LLM 错误] invalid api key')).toBe('[LLM 错误] invalid api key')
  })

  it('catch 标记', () => {
    expect(extractErrorTail('部分输出\n[error] upstream reset')).toBe('[error] upstream reset')
  })

  it('正文含配额词但尾部是网络错误 → 只返回错误尾注(不含正文配额词)', () => {
    const tail = extractErrorTail('本月 API 配额使用率 60%\n\n[中断] network timeout')
    expect(tail).toBe('[中断] network timeout')
    expect(tail).not.toContain('配额')
  })

  it('正文含方括号文本不误当标记(取真正的错误标记)', () => {
    expect(extractErrorTail('结果 [重要] 提示\n[error] real failure')).toBe(
      '[error] real failure',
    )
  })

  it('取「最后一个」标记(正文里恰好出现标记字样时不误取)', () => {
    // 正文自己引用了 [中断] 字样,真错误尾注在最后
    expect(extractErrorTail('用户问「[中断]怎么用」\n[中断] actual abort error')).toBe(
      '[中断] actual abort error',
    )
  })

  it('无标记返回 null(纯正文 / 纯成功输出)', () => {
    expect(extractErrorTail('正常周报正文,没有错误')).toBeNull()
    expect(extractErrorTail('429 配额 用量上限')).toBeNull() // 正文含配额词但无标记
  })

  it('标记后无内容返回 null', () => {
    expect(extractErrorTail('正文\n[中断]   ')).toBeNull()
  })

  it('空/undefined 返回 null', () => {
    expect(extractErrorTail('')).toBeNull()
    expect(extractErrorTail(undefined)).toBeNull()
    expect(extractErrorTail(null)).toBeNull()
  })
})

describe('hasInterruptMarker — 渲染层去重判定', () => {
  it('含中断标记返回 true', () => {
    expect(hasInterruptMarker('正文\n\n[中断] 429')).toBe(true)
  })

  it('不含标记返回 false', () => {
    expect(hasInterruptMarker('正常内容')).toBe(false)
  })

  it('空/undefined/null 返回 false(不抛错)', () => {
    expect(hasInterruptMarker('')).toBe(false)
    expect(hasInterruptMarker(undefined)).toBe(false)
    expect(hasInterruptMarker(null)).toBe(false)
  })

  it('其它标记(LLM错误/catch)不算中断标记(渲染层只据 [中断] 去重)', () => {
    expect(hasInterruptMarker('[LLM 错误] x')).toBe(false)
    expect(hasInterruptMarker('[error] y')).toBe(false)
  })
})
