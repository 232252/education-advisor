// =============================================================
// batch 27 — mapCropBoxToPage 映射后 x+w/y+h 不得越页
// 原实现 x、w 独立钳制:crop.x=0.9,w=0.1,inner.x=0.5,w=1 →
// x=0.95,w=0.1 → x+w=1.05 出页,批注框画到纸外。
// 契约: 映射结果 x+w ≤ 1 且 y+h ≤ 1(w 钳至 1-x,h 钳至 1-y)。
// =============================================================

import { beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return `${tmpBase}/crop-box-overflow-test-${Date.now()}`
      throw new Error(`Unexpected path: ${name}`)
    }),
    completeSimple: vi.fn(),
    paperFilePath: vi.fn(),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: mocks.completeSimple,
  getEnvApiKey: () => undefined,
}))
vi.mock('@earendil-works/pi-ai', () => ({
  parseJsonWithRepair: (s: string) => JSON.parse(s),
}))
vi.mock('@napi-rs/canvas', () => ({
  loadImage: async () => {
    throw new Error('skip crop in test')
  },
  createCanvas: () => {
    throw new Error('skip crop in test')
  },
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeSimple(...args),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ models: { agentRuntime: 'pi' } }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => undefined },
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: { paperFilePath: mocks.paperFilePath },
}))

import { mapCropBoxToPage } from '../../src/main/services/grading/staged-pipeline'

describe('mapCropBoxToPage — 越页钳制', () => {
  it('贴右缘裁剪框内的右半区: x+w 不得超过 1', () => {
    const r = mapCropBoxToPage(
      { page: 0, x: 0.9, y: 0, w: 0.1, h: 1 },
      { page: 0, x: 0.5, y: 0, w: 1, h: 1 },
    )
    expect(r.x).toBeCloseTo(0.95, 10)
    expect(r.x + r.w).toBeLessThanOrEqual(1)
    expect(r.w).toBeCloseTo(0.05, 10)
  })

  it('贴下缘裁剪框内的下半区: y+h 不得超过 1', () => {
    const r = mapCropBoxToPage(
      { page: 0, x: 0, y: 0.8, w: 1, h: 0.2 },
      { page: 0, x: 0, y: 0.5, w: 1, h: 1 },
    )
    expect(r.y).toBeCloseTo(0.9, 10)
    expect(r.y + r.h).toBeLessThanOrEqual(1)
    expect(r.h).toBeCloseTo(0.1, 10)
  })

  it('页内正常映射不受影响(中段值)', () => {
    const r = mapCropBoxToPage(
      { page: 1, x: 0.2, y: 0.2, w: 0.5, h: 0.5 },
      { page: 0, x: 0.25, y: 0.5, w: 0.5, h: 0.25 },
    )
    expect(r).toEqual({ page: 1, x: 0.325, y: 0.45, w: 0.25, h: 0.125 })
  })
})