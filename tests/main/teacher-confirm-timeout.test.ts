// =============================================================
// batch 30 — 教师确认须有超时兜底,不永久挂起
// 渲染端窗口销毁/不回传时 waiter 永久挂起且 Map 泄漏,删考试/极致
// AI 工具卡死。契约: 超时未回传 → 自动拒绝(操作取消),waiter 清理。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  requestTeacherConfirm,
  resetTeacherConfirmForTests,
  setTeacherConfirmSender,
} from '../../src/main/services/teacher-confirm'

beforeEach(() => {
  vi.useFakeTimers()
  resetTeacherConfirmForTests()
})
afterEach(() => {
  resetTeacherConfirmForTests()
  vi.useRealTimers()
})

describe('requestTeacherConfirm — 超时兜底', () => {
  it('教师不回传(窗口销毁) → 超时自动拒绝,不永久挂起', async () => {
    // sender 只推送,不模拟回传(教师未点击/窗口已销毁)
    setTeacherConfirmSender(() => {})
    const p = requestTeacherConfirm({ kind: 'delete-exam', detail: '期中考试' })
    const assertion = expect(p).rejects.toThrow()
    // 推进超过超时上限
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    await assertion
  })

  it('教师在超时前回传 → 正常解析(不回归)', async () => {
    let capturedId = ''
    setTeacherConfirmSender((req) => {
      capturedId = req.id
    })
    const p = requestTeacherConfirm({ kind: 'extreme-grading' })
    // 立即回传确认
    const { resolveTeacherConfirm } = await import('../../src/main/services/teacher-confirm')
    resolveTeacherConfirm(capturedId, true)
    await expect(p).resolves.toBe(true)
  })
})