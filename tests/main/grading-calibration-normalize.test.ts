// =============================================================
// batch 103 — saveOverlayPrintSettings 校准值 Number 校验后原样落库
// Number(c.scalePct) 校验通过却存原值: 网关 JSON 可达的字符串数字
// ('100'/'0.5')落库后 overlay-layout `x*scale+dx` 变字符串拼接坐标
// 污染,OverlayPrintDocument .toFixed 崩打印页。
// 契约: 校验通过的校准值归一化为 number 落库;非法值仍拒。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `grading-calib-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { gradingService } = await import('../../src/main/services/grading/grading-service')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('saveOverlayPrintSettings — 校准归一化', () => {
  it('字符串数字校验通过后落库为 number(缺陷形态: 原样存字符串)', async () => {
    const task = await gradingService.createTask({ name: '校准归一', semester: 's' })
    const updated = await gradingService.saveOverlayPrintSettings(task.id, {
      calibration: { scalePct: '100', dxMm: '0.5', dyMm: '-1' } as never,
    })
    const c = updated.overlayPrint?.calibration as {
      scalePct: unknown
      dxMm: unknown
      dyMm: unknown
    }
    expect(typeof c.scalePct).toBe('number')
    expect(typeof c.dxMm).toBe('number')
    expect(typeof c.dyMm).toBe('number')
    expect(c.scalePct).toBe(100)
    expect(c.dxMm).toBe(0.5)
    expect(c.dyMm).toBe(-1)
    // 往返读回仍是 number
    const reread = await gradingService.getTask(task.id)
    expect(typeof (reread.overlayPrint?.calibration as { scalePct: unknown }).scalePct).toBe(
      'number',
    )
  })

  it('非法校准仍拒(回归锚)', async () => {
    const task = await gradingService.createTask({ name: '校准拒绝', semester: 's' })
    await expect(
      gradingService.saveOverlayPrintSettings(task.id, {
        calibration: { scalePct: 120, dxMm: 0, dyMm: 0 },
      }),
    ).rejects.toThrow(/scalePct/)
    await expect(
      gradingService.saveOverlayPrintSettings(task.id, {
        calibration: { scalePct: 100, dxMm: '', dyMm: 0 } as never,
      }),
    ).rejects.toThrow()
  })

  it('number 入参照常(回归锚)', async () => {
    const task = await gradingService.createTask({ name: '校准正常', semester: 's' })
    const updated = await gradingService.saveOverlayPrintSettings(task.id, {
      calibration: { scalePct: 102, dxMm: 1.5, dyMm: -2 },
    })
    expect(updated.overlayPrint?.calibration).toEqual({ scalePct: 102, dxMm: 1.5, dyMm: -2 })
  })
})
