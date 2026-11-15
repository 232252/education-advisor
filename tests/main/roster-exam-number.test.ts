// =============================================================
// batch 48 — applyStudentRosterProfile 丢失 examNumber
// fieldsToProfilePatch 调用未转发 patch.examNumber → 名册考号列
// 永不落盘,成绩导入按考号匹配学生静默失败。
// 契约: 考号随档案写入(仅考号无学号时学号回退考号,既有归一化规则)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  profileUpdate: vi.fn(),
}))

vi.mock('../../src/main/services/profile-service', () => ({
  profileService: { update: mocks.profileUpdate },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: vi.fn(), hasPrivacyPassword: () => false },
}))
vi.mock('../../src/main/services/agent/privacy-guard', () => ({
  invalidatePrivacyGuardCache: vi.fn(),
}))

const { applyStudentRosterProfile } = await import('../../src/main/services/profile-import')

describe('applyStudentRosterProfile — 考号落盘', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.profileUpdate.mockResolvedValue({ success: true })
  })

  it('仅考号字段也写入档案(学号回退考号)', async () => {
    const result = await applyStudentRosterProfile('张三', { examNumber: 'E20260101' })
    expect(result).toEqual({ written: true })
    expect(mocks.profileUpdate).toHaveBeenCalledWith(
      '张三',
      expect.objectContaining({ examNumber: 'E20260101', studentNumber: 'E20260101' }),
    )
  })

  it('学号与考号并存时两者都保留', async () => {
    await applyStudentRosterProfile('李四', { studentNumber: 'S001', examNumber: 'E002' })
    expect(mocks.profileUpdate).toHaveBeenCalledWith(
      '李四',
      expect.objectContaining({ studentNumber: 'S001', examNumber: 'E002' }),
    )
  })
})