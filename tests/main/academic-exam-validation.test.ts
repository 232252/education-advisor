// =============================================================
// createExam — date 必须是非空字符串
// 旧实现只校验 name/subjects,date=42 原样落盘 → 渲染端
// sortByDateDesc 对 number 调 .localeCompare 抛 TypeError。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ createExam: vi.fn() }))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: { createExam: mocks.createExam },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/exam-validation-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerAcademicExamHandlers } = await import('../../src/main/ipc/academic/exam-handlers')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')

const event = {} as never
const validExam = { name: '月考', subjects: ['math'], date: '2026-05-01', semester: '2025-2026-2' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createExam.mockResolvedValue({ id: 'exam-1', ...validExam })
  registerAcademicExamHandlers()
})

describe('createExam — date 校验', () => {
  it('date 为 number 必须拒绝,不得落盘', async () => {
    const r = (await invokeRegisteredHandler('academic:create-exam', event, [
      { ...validExam, date: 42 },
    ])) as { success: boolean; error?: string }
    expect(r.success).toBe(false)
    expect(r.error).toContain('date')
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('date 缺失必须拒绝', async () => {
    const { date: _omit, ...noDate } = validExam
    const r = (await invokeRegisteredHandler('academic:create-exam', event, [noDate])) as {
      success: boolean
      error?: string
    }
    expect(r.success).toBe(false)
    expect(r.error).toContain('date')
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('合法 date 正常创建', async () => {
    const r = (await invokeRegisteredHandler('academic:create-exam', event, [validExam])) as {
      success: boolean
    }
    expect(r.success).toBe(true)
    expect(mocks.createExam).toHaveBeenCalledTimes(1)
  })
})