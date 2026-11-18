// =============================================================
// batch 108 — parseDeductions reason 劈代理对(码点截断同型漏网)
// reason.slice(0,60) 第 60 单元为高代理时产生 lone surrogate →
// IPC 渲染批注乱码。rubric-refine note.slice(0,60) 同型。
// 契约: 截断无孤立代理项;短文本原样。
// =============================================================

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { parseDeductions } = await import('../../src/main/services/grading/grading-pipeline')

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('parseDeductions — reason 码点安全', () => {
  it('第 60 单元为高代理时无孤立代理(缺陷形态: slice 直劈)', () => {
    const reason = `${'x'.repeat(59)}😀${'y'.repeat(20)}`
    const out = parseDeductions([{ points: 1, reason }], 10, 5)
    expect(out).toBeTruthy()
    expect(LONE.test(out?.[0]?.reason ?? '')).toBe(false)
    expect((out?.[0]?.reason ?? '').length).toBeLessThanOrEqual(60)
  })

  it('短 reason 原样(回归锚)', () => {
    const out = parseDeductions([{ points: 2, reason: '单位未换算' }], 10, 8)
    expect(out?.[0]?.reason).toBe('单位未换算')
    expect(out?.[0]?.points).toBe(2)
  })

  it('满分题不保留扣分(回归锚)', () => {
    expect(parseDeductions([{ points: 1, reason: 'x' }], 10, 10)).toBeUndefined()
  })
})
