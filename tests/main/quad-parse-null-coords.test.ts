// batch 116 — parseQuadResponse 把 null/空串/布尔坐标当数值
// Number(null)=0、Number('')=0、Number(true)=1 随后 isFinite 恒真,
// AI 返回 {"tl":{"x":null,"y":null}} 被当 (0,0) 产出角点错位的"合法"四点
// → 套打红痕整体偏移。修复: typeof number 前置守卫。

import { describe, expect, it } from 'vitest'
import { parseQuadResponse } from '../../src/main/services/grading/quad-cv'

const good = '{"tl":{"x":0.04,"y":0.03},"tr":{"x":0.96,"y":0.05},"br":{"x":0.95,"y":0.97},"bl":{"x":0.05,"y":0.96}}'

describe('parseQuadResponse — 坐标类型守卫', () => {
  it('null 坐标返回 null(缺陷形态: 当 0 通过)', () => {
    const bad = good.replace('"x":0.04', '"x":null').replace('"y":0.03', '"y":null')
    expect(parseQuadResponse(bad, 1000, 1400)).toBeNull()
  })

  it('空串坐标返回 null', () => {
    const bad = good.replace('"x":0.96', '"x":""')
    expect(parseQuadResponse(bad, 1000, 1400)).toBeNull()
  })

  it('布尔坐标返回 null', () => {
    const bad = good.replace('"x":0.95', '"x":true')
    expect(parseQuadResponse(bad, 1000, 1400)).toBeNull()
  })

  it('数字字符串坐标同样拒绝(只认 number)', () => {
    const bad = good.replace('"y":0.97', '"y":"0.97"')
    expect(parseQuadResponse(bad, 1000, 1400)).toBeNull()
  })

  it('合法数值照常解析(回归锚)', () => {
    const q = parseQuadResponse(good, 1000, 1400)
    expect(q).not.toBeNull()
    expect(q?.tl.x).toBeCloseTo(40, 5)
    expect(q?.source).toBe('ai')
  })

  it('围栏包裹照常解析(回归锚)', () => {
    expect(parseQuadResponse('```json\n' + good + '\n```', 1000, 1400)).not.toBeNull()
  })
})