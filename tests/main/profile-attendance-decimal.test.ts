// batch 113 — attendanceRate 只认十进制文本
// 缺陷: 字符串分支 Number.isFinite(Number(rate)) 放行 '0x10'→16、'1e3'→1000、
// 'Infinity',与 grade-sheet parseScoreCell 已确立的"只认十进制"口径背离,
// 出勤率 1000 污染统计/打印。修复: 复用 shared 十进制正则(单一来源)。

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `profile-att-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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

describe('profileService — attendanceRate 十进制口径', () => {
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

  it.each(['0x10', '1e3', 'Infinity', '-Infinity', 'NaN'])(
    '非十进制文本 %s 应拒绝(缺陷形态: 放行入库)',
    async (bad) => {
      const result = await profileService.set('出勤丙', { attendanceRate: bad as never })
      expect(result.success).toBe(false)
      expect(result.error).toContain('attendanceRate')
    },
  )

  it('合法十进制字符串仍归一为 number(回归锚)', async () => {
    const result = await profileService.set('出勤丁', { attendanceRate: '95.5' as never })
    expect(result.success).toBe(true)
    const got = await profileService.get('出勤丁')
    expect(got.attendanceRate).toBe(95.5)
  })

  it('number 类型有限值照常接受(回归锚)', async () => {
    const result = await profileService.set('出勤戊', { attendanceRate: 88 })
    expect(result.success).toBe(true)
  })

  it('number 类型 Infinity 仍拒绝(回归锚)', async () => {
    const result = await profileService.set('出勤己', { attendanceRate: Number.POSITIVE_INFINITY })
    expect(result.success).toBe(false)
  })
})