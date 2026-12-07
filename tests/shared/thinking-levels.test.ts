import { describe, expect, it } from 'vitest'
import {
  dshReasoningEfforts,
  effectiveThinkingLevel,
  supportedThinkingLevels,
} from '../../src/shared/thinking-levels'

// MiniMax（中国）目录里的 MiniMax-M3.1-Flash：思考不能关闭，档位低 ~ 极限
const CANNOT_TURN_OFF = {
  off: null,
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
}

describe('supportedThinkingLevels（界面列哪些档）', () => {
  it('没有档位表时是 pi-ai 的缺省五档（xhigh / max 没有目录依据）', () => {
    expect(supportedThinkingLevels(undefined)).toEqual([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
    ])
  })

  it('目录里写成 null 的档不出现', () => {
    // deepseek-flash 只接受 low / high
    expect(
      supportedThinkingLevels({ minimal: null, low: 'low', medium: null, high: 'high', max: 'max' }),
    ).toEqual(['off', 'low', 'high', 'max'])
  })

  it('不能关闭思考的模型不列「关」——目录里 off 是 null', () => {
    // 缺陷形态：以前「关」无条件保留，教师选了「关」，实际发的是不带档位 = 厂商默认（MiniMax 是最高档）
    expect(supportedThinkingLevels(CANNOT_TURN_OFF)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })

  it('目录没写的基础档按 pi-ai 的缺省算可用；minimal / xhigh / max 没写就是没有', () => {
    // Bedrock 上的 Claude 只标了 xhigh / max
    expect(supportedThinkingLevels({ xhigh: 'xhigh', max: 'max' })).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(supportedThinkingLevels({})).toEqual(['off', 'low', 'medium', 'high'])
  })
})

describe('dshReasoningEfforts（pi 目录 → dsh profile 的 reasoningEfforts）', () => {
  it('有值的档原样发', () => {
    expect(dshReasoningEfforts({ high: 'xhigh', low: 'low' })).toMatchObject({
      high: 'xhigh',
      low: 'low',
    })
  })

  it('目录里的 null 一律不写，off 也不例外', () => {
    // 缺陷形态（400 / 2013 的根因）：以前把 off: null 原样写上去，
    // 而 dsh 那头 off: null 的意思是「可以关闭，发送时不带参数」——正好相反。
    expect(dshReasoningEfforts(CANNOT_TURN_OFF)).toEqual({
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max',
    })
  })

  it('目录没写 off = 可以关闭：写成 off: null（关闭就是不带参数）', () => {
    expect(dshReasoningEfforts({ low: 'low', medium: null, high: 'high' })).toMatchObject({
      off: null,
    })
  })

  it('目录没写 low / medium / high 按原名发；minimal / xhigh / max 没写不补', () => {
    expect(dshReasoningEfforts({ xhigh: 'xhigh', max: 'max' })).toEqual({
      off: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max',
    })
  })

  it('目录里的其它键不带上去（发错值是整轮失败）', () => {
    expect(dshReasoningEfforts({ ultra: 'ultra', low: 'low' })).not.toHaveProperty('ultra')
  })

  it('没有目录时整个字段不声明，沿用 dsh 自己的能力', () => {
    expect(dshReasoningEfforts(undefined)).toBeUndefined()
  })
})

describe('effectiveThinkingLevel（这一轮实际发哪一档）', () => {
  it('所选档可用就用它', () => {
    expect(effectiveThinkingLevel('high', ['off', 'low', 'high'])).toBe('high')
  })

  it('所选档不可用时升到它之上最近的可用档', () => {
    // 缺陷形态：以前一律显示「关」，而「关」对这个模型根本不存在
    expect(effectiveThinkingLevel('medium', ['off', 'low', 'high'])).toBe('high')
    expect(effectiveThinkingLevel('minimal', ['off', 'low', 'high'])).toBe('low')
  })

  it('不能关闭思考的模型上选了「关」，落到最低可用档', () => {
    expect(effectiveThinkingLevel('off', ['low', 'medium', 'high'])).toBe('low')
  })

  it('上面没有可用档时取下面最近的', () => {
    expect(effectiveThinkingLevel('max', ['off', 'low', 'medium'])).toBe('medium')
  })

  it('一档都没有时回落到「关」（不带档位）', () => {
    expect(effectiveThinkingLevel('medium', [])).toBe('off')
  })
})
