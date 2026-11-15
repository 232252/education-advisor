// =============================================================
// feishu reply-session summarize — 摘要截断不得劈开 emoji 代理对
//
// 缺陷: flat.slice(0,50) 按 UTF-16 截断,边界 emoji 产生孤立代理项,
// 关流摘要被官方拒收。契约: 按码点截断,无孤立代理项。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { summarize } from '../../src/main/services/channels/adapters/feishu/reply-session'

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true
    }
  }
  return false
}

describe('summarize — 代理对安全', () => {
  it('边界恰为 emoji 高代理时不产生孤立代理项', () => {
    // 49 个 ASCII + emoji:第 50 个 UTF-16 单元恰为 emoji 高代理
    const text = `${'a'.repeat(49)}😀${'b'.repeat(20)}`
    const out = summarize(text)
    expect(hasLoneSurrogate(out)).toBe(false)
    expect(out).toContain('…')
  })

  it('短文本原样(不回归)', () => {
    expect(summarize('你好 世界')).toBe('你好 世界')
  })

  it('长纯中文截断仍生效', () => {
    const out = summarize('中'.repeat(80))
    expect(out.length).toBeLessThanOrEqual(52)
    expect(out).toContain('…')
    expect(hasLoneSurrogate(out)).toBe(false)
  })

  it('空白归一为单空格(不回归)', () => {
    expect(summarize('a\n\nb\t c')).toBe('a b c')
  })
})