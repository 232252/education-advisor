// batch 55 — eaa_range 缺日期校验 → CLI 参数注入
// summaryTool 已校验 isValidIsoDate("否则 '--limit' 被 CLI 当选项"),
// rangeTool 直传原始字符串。契约: start/end 非 YYYY-MM-DD 先抛错。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  safeExecute: vi.fn(async () => ({ success: true, data: { total: 0, events: [] }, stderr: '', exitCode: 0 })),
}))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'userData'
        ? path.join(fileTmpDir(), `eaa-range-test-${Date.now()}`)
        : '',
    isPackaged: false,
  },
}))
vi.mock('../../src/main/services/profile-service', () => ({
  profileService: { get: vi.fn(), update: vi.fn() },
}))
vi.mock('../../src/main/services/eaa/tools/sanitize', () => ({
  safeExecute: mocks.safeExecute,
  executeWithSignal: vi.fn(),
}))

import { rangeTool } from '../../src/main/services/eaa/tools/report-tools'

describe('eaa_range — 日期校验', () => {
  it('start 为 --limit 时抛错且不执行 CLI', async () => {
    mocks.safeExecute.mockClear()
    await expect(
      rangeTool.execute('t', { start: '--limit', end: '2026-01-01' }),
    ).rejects.toThrow(/YYYY-MM-DD/)
    expect(mocks.safeExecute).not.toHaveBeenCalled()
  })

  it('end 非法同样拒绝', async () => {
    mocks.safeExecute.mockClear()
    await expect(
      rangeTool.execute('t', { start: '2026-01-01', end: 'not-a-date' }),
    ).rejects.toThrow(/YYYY-MM-DD/)
    expect(mocks.safeExecute).not.toHaveBeenCalled()
  })

  it('合法日期正常执行', async () => {
    mocks.safeExecute.mockClear()
    await rangeTool.execute('t', { start: '2026-01-01', end: '2026-01-31' })
    expect(mocks.safeExecute).toHaveBeenCalledTimes(1)
  })
})