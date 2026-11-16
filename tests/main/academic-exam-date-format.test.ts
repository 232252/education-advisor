// =============================================================
// batch 84 — createExam 日期须为真实存在的 YYYY-MM-DD
// 缺陷: IPC 层仅校验非空字符串,'2026-13-99'/'昨天'/'2026-5-1' 原样
// 落盘 → 学业页按日期排序/学期筛选错乱;eaa_import_grades 直传
// exam_date 同样绕过。契约: 非法格式/不存在的日期拒绝,不落盘不建考试。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ createExam: vi.fn() }))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: { createExam: mocks.createExam },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/exam-date-format-test' },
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

describe('createExam — date 格式与真实性校验', () => {
  it.each(['2026-13-99', '昨天', '2026-5-1', '2026-02-30', '2026/05/01', '2026-05-01T00:00:00'])(
    '非法日期 %s 必须拒绝,不得落盘',
    async (bad) => {
      const r = (await invokeRegisteredHandler('academic:create-exam', event, [
        { ...validExam, date: bad },
      ])) as { success: boolean; error?: string }
      expect(r.success).toBe(false)
      expect(r.error).toContain('date')
      expect(mocks.createExam).not.toHaveBeenCalled()
    },
  )

  it('闰年 2028-02-29 合法(真实性按历法判定)', async () => {
    const r = (await invokeRegisteredHandler('academic:create-exam', event, [
      { ...validExam, date: '2028-02-29' },
    ])) as { success: boolean }
    expect(r.success).toBe(true)
    expect(mocks.createExam).toHaveBeenCalledTimes(1)
  })

  it('平年 2026-02-29 不存在,必须拒绝', async () => {
    const r = (await invokeRegisteredHandler('academic:create-exam', event, [
      { ...validExam, date: '2026-02-29' },
    ])) as { success: boolean; error?: string }
    expect(r.success).toBe(false)
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('合法 date 正常创建(回归锚)', async () => {
    const r = (await invokeRegisteredHandler('academic:create-exam', event, [validExam])) as {
      success: boolean
    }
    expect(r.success).toBe(true)
    expect(mocks.createExam).toHaveBeenCalledTimes(1)
  })
})
