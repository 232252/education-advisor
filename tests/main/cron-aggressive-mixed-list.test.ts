// =============================================================
// batch 78 — cron 激进护栏须拦截混合列表/步进列表(成本失控)
// 缺陷: 步进正则要求整字段匹配,纯数字列表要求每项纯数字。
// "*/1,30 * * * *"(含 */1 非纯数字)与 "0,1-59 * * * *"(含范围项)
// 均通过 node-cron 校验且每分钟触发,护栏返回 false → bitable+LLM 每分钟跑。
// 契约: 逐逗号项展开(范围/步进求最小相邻间隔)统一判定。
// 注意: 纯范围 0-30/5-59 放行为既定口径(cron-service-bitable-guard 已锁),不推翻。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))

import { isTooAggressiveCron } from '../../src/main/services/cron/schedule-validation'

describe('isTooAggressiveCron — 混合列表/步进列表', () => {
  it('*/1,30(步进+数字混合,每分钟级) → 激进', () => {
    expect(isTooAggressiveCron('*/1,30 * * * *')).toBe(true)
  })

  it('0,1-59(数字+全范围混合,每分钟级) → 激进', () => {
    expect(isTooAggressiveCron('0,1-59 * * * *')).toBe(true)
  })

  it('*/2,40(步进2分钟) → 激进', () => {
    expect(isTooAggressiveCron('*/2,40 * * * *')).toBe(true)
  })

  it('0,1,2(密集纯数字列表) → 激进(回归锚)', () => {
    expect(isTooAggressiveCron('0,1,2,3,4,5 * * * *')).toBe(true)
  })

  it('0,15,30,45(稀疏列表) → 不激进(回归锚)', () => {
    expect(isTooAggressiveCron('0,15,30,45 * * * *')).toBe(false)
  })

  it('*/5(步进5分钟) → 不激进(回归锚)', () => {
    expect(isTooAggressiveCron('*/5 * * * *')).toBe(false)
  })

  it('0-30(纯范围,既定放行口径) → 不激进(回归锚)', () => {
    expect(isTooAggressiveCron('0-30 * * * *')).toBe(false)
  })

  it('5-59(纯范围,既定放行口径) → 不激进(回归锚)', () => {
    expect(isTooAggressiveCron('5-59 * * * *')).toBe(false)
  })

  it('0,30(稀疏两项,间隔30) → 不激进', () => {
    expect(isTooAggressiveCron('0,30 * * * *')).toBe(false)
  })

  it('*/10,20,40(步进10+稀疏数字) → 不激进', () => {
    expect(isTooAggressiveCron('*/10,20,40 * * * *')).toBe(false)
  })
})