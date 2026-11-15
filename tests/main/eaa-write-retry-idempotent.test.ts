// =============================================================
// batch 36 — 写命令空 stdout 不得重试(防重复加分/导入)
// EAA_EMPTY_STDOUT(退出码 0 但空输出)首次可能已落盘,写路径重试
// 致重复加分/重复导入。契约: 写命令跳过 EAA_EMPTY_STDOUT 重试,
// 读命令与 os error 5 重试不变。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import { applyTransientRetries } from '../../src/main/services/eaa/execution-policy'

const emptyStdoutResult = {
  success: false,
  data: null,
  stderr: '[EAA_EMPTY_STDOUT] empty output',
  exitCode: 0,
}

describe('applyTransientRetries — 写命令空 stdout 不重试', () => {
  it('isWrite=true 且 EAA_EMPTY_STDOUT → 不重试(防重复落盘)', async () => {
    const run = vi.fn(async () => emptyStdoutResult)
    const result = await applyTransientRetries(run, emptyStdoutResult, 'write "add"', undefined, true)
    expect(run).not.toHaveBeenCalled()
    expect(result.success).toBe(false)
  })

  it('读命令 EAA_EMPTY_STDOUT 仍重试(不回归)', async () => {
    const run = vi.fn(async () => ({ success: true, data: { ok: 1 }, stderr: '', exitCode: 0 }))
    const result = await applyTransientRetries(run, emptyStdoutResult, 'read "score"', undefined, false)
    expect(run).toHaveBeenCalled()
    expect(result.success).toBe(true)
  })

  it('写命令 os error 5 仍重试(不回归)', async () => {
    const osErr = { success: false, data: null, stderr: 'os error 5', exitCode: 1 }
    const run = vi.fn(async () => ({ success: true, data: { ok: 1 }, stderr: '', exitCode: 0 }))
    const result = await applyTransientRetries(run, osErr, 'write "add"', undefined, true)
    expect(run).toHaveBeenCalled()
    expect(result.success).toBe(true)
  })
})