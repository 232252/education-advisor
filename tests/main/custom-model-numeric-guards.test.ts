// =============================================================
// 自定义模型数值防呆 — contextWindow/maxOutputTokens 等必须有限合法
//
// 缺陷: IPC → addCustomModelEntry/updateCustomModelEntry 对数值零校验,
// NaN/Infinity/负数/字符串直达 settings.json(JSON 序列化变 null 或脏值),
// 后续压缩阈值/上下文预算按脏值计算。这里钉死服务层拒绝契约:
// 抛错且不落盘(与 settingsService.setCustomModels 的 throw 风格一致,
// handleIpc 会把 throw 包装成 {success:false,error} 信封)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  customModels: {} as Record<string, Record<string, unknown>[]>,
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ models: { customModels: state.customModels } }),
    setCustomModels: (providerId: string, models: Record<string, unknown>[]) => {
      state.customModels[providerId] = models
    },
  },
}))

import {
  addCustomModelEntry,
  updateCustomModelEntry,
} from '../../src/main/services/pi-ai/custom-models'

beforeEach(() => {
  state.customModels = {}
})

describe('addCustomModelEntry — 数值防呆', () => {
  it.each([
    ['contextWindow', Number.NaN],
    ['contextWindow', Number.POSITIVE_INFINITY],
    ['contextWindow', 0],
    ['contextWindow', -100],
    ['contextWindow', '32768'],
    ['maxOutputTokens', Number.NaN],
    ['maxOutputTokens', -1],
    ['maxOutputTokens', 1.5],
    ['costPerInputToken', Number.NaN],
    ['costPerInputToken', -0.01],
    ['costPerOutputToken', Number.POSITIVE_INFINITY],
  ])('拒绝非法 %s=%j 且不落盘', (field, value) => {
    expect(() =>
      addCustomModelEntry('gw', { id: 'm1', [field]: value } as Record<string, unknown> as never),
    ).toThrow()
    expect(state.customModels.gw ?? []).toHaveLength(0)
  })

  it('合法值正常保存', () => {
    const info = addCustomModelEntry('gw', {
      id: 'm1',
      contextWindow: 65536,
      maxOutputTokens: 8192,
      costPerInputToken: 0.5,
    })
    expect(info.contextWindow).toBe(65536)
    expect(state.customModels.gw?.[0]?.contextWindow).toBe(65536)
  })

  it('缺省时保持保守默认(32768/4096)', () => {
    const info = addCustomModelEntry('gw', { id: 'm1' })
    expect(info.contextWindow).toBe(32768)
    expect(info.maxOutputTokens).toBe(4096)
  })
})

describe('updateCustomModelEntry — 数值防呆', () => {
  beforeEach(() => {
    addCustomModelEntry('gw', { id: 'm1', contextWindow: 32768, maxOutputTokens: 4096 })
  })

  it.each([
    ['contextWindow', Number.NaN],
    ['contextWindow', -5],
    ['maxOutputTokens', Number.POSITIVE_INFINITY],
    ['costPerOutputToken', -1],
  ])('拒绝非法 %s=%j 且保留原值', (field, value) => {
    expect(() =>
      updateCustomModelEntry('gw', 'm1', { [field]: value } as Record<string, unknown> as never),
    ).toThrow()
    expect(state.customModels.gw?.[0]?.contextWindow).toBe(32768)
    expect(state.customModels.gw?.[0]?.maxOutputTokens).toBe(4096)
  })

  it('未指定数值字段时保持原值', () => {
    expect(updateCustomModelEntry('gw', 'm1', { name: '新名字' })).toBe(true)
    expect(state.customModels.gw?.[0]?.contextWindow).toBe(32768)
    expect(state.customModels.gw?.[0]?.name).toBe('新名字')
  })
})