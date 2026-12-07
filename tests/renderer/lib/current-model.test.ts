// =============================================================
// pickCurrentModel — 「当前模型」只有一种取法
// dsh 的 agent-default-model 优先;没有时回落到旧设置。
// 对话店、模型页的「当前模型」卡、批改模型卡共用,显示的才是同一个模型。
// =============================================================

import { describe, expect, it } from 'vitest'
import { pickCurrentModel } from '../../../src/renderer/lib/current-model'

const LEGACY = {
  defaultProvider: 'openai',
  defaultModel: '',
  highQualityModel: 'gpt-5',
  lowCostModel: 'gpt-4o-mini',
}

describe('pickCurrentModel', () => {
  it('dsh 的当前模型优先,不看旧设置', () => {
    expect(
      pickCurrentModel({ provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' }, LEGACY),
    ).toEqual({ provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' })
  })

  it('没有 dsh 路由(null / undefined)时回落到旧设置:高质量 → 低成本', () => {
    expect(pickCurrentModel(null, LEGACY)).toEqual({ provider: 'openai', model: 'gpt-5' })
    expect(pickCurrentModel(undefined, { ...LEGACY, highQualityModel: '' })).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    expect(pickCurrentModel(null, { ...LEGACY, defaultModel: 'gpt-default' })).toEqual({
      provider: 'openai',
      model: 'gpt-default',
    })
  })

  it('什么都没有:两个空串(不编一个出来)', () => {
    expect(pickCurrentModel(null, undefined)).toEqual({ provider: '', model: '' })
    expect(pickCurrentModel(null, {})).toEqual({ provider: '', model: '' })
  })

  it('路由只写了一半时与对话店同一条链:provider 取路由的,model 回落', () => {
    expect(pickCurrentModel({ provider: 'zai-coding-cn', model: '' }, LEGACY)).toEqual({
      provider: 'zai-coding-cn',
      model: 'gpt-5',
    })
  })
})
