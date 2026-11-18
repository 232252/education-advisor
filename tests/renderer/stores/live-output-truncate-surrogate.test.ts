// batch 126 — liveOutput 截断 slice(-N) 劈代理对
// 超 1MB 保留尾部用裸 slice,切口落在低代理时产生孤立代理
// (batch96/111 已修同型,此处漏网)。修复: 截断点按码点前进。

import { afterEach, describe, expect, it } from 'vitest'
import {
  _appendLiveOutput,
  _flushLiveOutput,
  resetLiveOutputBuffer,
} from '../../../src/renderer/stores/agent/live-output'
import type { AgentState } from '../../../src/renderer/stores/agent/types'

const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

afterEach(() => {
  resetLiveOutputBuffer()
})

describe('liveOutput — 截断码点安全', () => {
  it('切口恰为低代理时整对丢弃(缺陷形态: 首字符孤立低代理)', () => {
    let state = { liveOutput: 'a😀' + 'a'.repeat(999_997) } as AgentState
    const set = (fn: (s: AgentState) => Partial<AgentState>) => {
      state = { ...state, ...fn(state) }
    }
    _appendLiveOutput('aa', set)
    _flushLiveOutput(set)
    expect(state.liveOutput).toContain('已截断')
    expect(hasLoneSurrogate(state.liveOutput)).toBe(false)
  })

  it('未超限不截断(回归锚)', () => {
    let state = { liveOutput: '短输出' } as AgentState
    const set = (fn: (s: AgentState) => Partial<AgentState>) => {
      state = { ...state, ...fn(state) }
    }
    _appendLiveOutput('追加', set)
    _flushLiveOutput(set)
    expect(state.liveOutput).toBe('短输出追加')
  })
})