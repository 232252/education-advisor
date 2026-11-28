// batch 117 — attendanceRate 千分位字符串入库变 null
// DECIMAL_TEXT_RE 放行 '1,000'(显式支持千分位),但 profile-service 归一
// Number('1,000')=NaN → JSON.stringify 落盘 null,教师录入静默丢失。
// grade-sheet 同口径消费方是 Number(t.replace(/,/g,'')),两处背离。

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `profile-att-k-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return tmpDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
}))

const { profileService } = await import('../../src/main/services/profile-service')

describe('profileService — attendanceRate 千分位', () => {
  beforeAll(async () => {
    await fsp.mkdir(path.join(tmpDir, 'eaa-data', 'profiles'), { recursive: true })
  })

  afterAll(async () => {
    try {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    vi.restoreAllMocks()
  })

  it("'1,000' 归一为 1000 不落 null(缺陷形态: NaN→null 静默丢失)", async () => {
    const result = await profileService.set('出勤庚', { attendanceRate: '1,000' as never })
    expect(result.success).toBe(true)
    const got = await profileService.get('出勤庚')
    expect(got.attendanceRate).toBe(1000)
  })

  it("'95,5' 非合法千分位仍拒绝(回归锚: 千分位须三位分组)", async () => {
    const result = await profileService.set('出勤辛', { attendanceRate: '95,5' as never })
    expect(result.success).toBe(false)
  })

  it('普通小数字符串行为不变(回归锚)', async () => {
    const result = await profileService.set('出勤壬', { attendanceRate: '95.5' as never })
    expect(result.success).toBe(true)
    const got = await profileService.get('出勤壬')
    expect(got.attendanceRate).toBe(95.5)
  })
})