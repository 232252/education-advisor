// =============================================================
// batch 89 — getClassGrades 缓存键 subjectId 哨兵不得与真实科目碰撞
// 缺陷: 键尾 subjectId??'all',自定义科目 id='all' 与「全科」查询
// 同键互串 — 全科结果被当单科返回(或反之)。
// 契约: 全科与 id='all' 单科查询各自落服务;各自重复查询仍命中缓存。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getClassGrades: vi.fn() }))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: { getClassGrades: mocks.getClassGrades },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/subject-sentinel-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerAcademicGradeHandlers } = await import(
  '../../src/main/ipc/academic/grade-handlers'
)
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')
const { academicCache } = await import('../../src/main/ipc/academic/cache')

const event = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  academicCache.classGrades.clear()
  registerAcademicGradeHandlers()
})

describe('getClassGrades 缓存键 — subjectId 哨兵', () => {
  it("全科查询与 id='all' 单科查询不共享缓存", async () => {
    mocks.getClassGrades
      .mockResolvedValueOnce({ 甲: [{ subjectId: 'math', score: 90 }] })
      .mockResolvedValueOnce({ 甲: [{ subjectId: 'all', score: 60 }] })

    const r1 = (await invokeRegisteredHandler('academic:get-class-grades', event, [
      ['甲'],
      'exam-1',
    ])) as { success: boolean; data: Record<string, Array<{ subjectId: string }>> }
    const r2 = (await invokeRegisteredHandler('academic:get-class-grades', event, [
      ['甲'],
      'exam-1',
      'all',
    ])) as { success: boolean; data: Record<string, Array<{ subjectId: string }>> }

    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(2)
    expect(r2.data.甲[0].subjectId).toBe('all')
  })

  it('同参数重复查询仍命中缓存(回归锚)', async () => {
    mocks.getClassGrades.mockResolvedValueOnce({ 甲: [] })
    await invokeRegisteredHandler('academic:get-class-grades', event, [['甲'], 'exam-1', 'math'])
    await invokeRegisteredHandler('academic:get-class-grades', event, [['甲'], 'exam-1', 'math'])
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(1)
  })
})
