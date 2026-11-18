// =============================================================
// batch 99 — getClassGrades 复合缓存键分段拼接仍可碰撞
// 键 = JSON(names)|examId|subjectId,examId/subjectId 未整体编码:
// ('x|y','z') 与 ('x','y|z') 拼出同串 → 后查命中前查缓存,
// 返回错误考试/科目的班级成绩(batch16 姓名段已 JSON 化,后两段漏网)。
// 契约: 不同 (examId,subjectId) 组合各自落服务;同参重复仍命中缓存。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getClassGrades: vi.fn() }))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: {
    getClassGrades: mocks.getClassGrades,
    listExams: vi.fn(),
    createExam: vi.fn(),
    deleteExam: vi.fn(),
  },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/class-cache-collision-test' },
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

describe('getClassGrades 缓存键 — 分段碰撞', () => {
  it("examId='x|y'+subject='z' 与 examId='x'+subject='y|z' 不共享缓存", async () => {
    mocks.getClassGrades
      .mockResolvedValueOnce({ 张三: [{ score: 90 }] })
      .mockResolvedValueOnce({ 张三: [{ score: 60 }] })
    const r1 = (await invokeRegisteredHandler('academic:get-class-grades', event, [
      ['张三'],
      'x|y',
      'z',
    ])) as { success: boolean; data: Record<string, Array<{ score: number }>> }
    const r2 = (await invokeRegisteredHandler('academic:get-class-grades', event, [
      ['张三'],
      'x',
      'y|z',
    ])) as { success: boolean; data: Record<string, Array<{ score: number }>> }
    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(2)
    expect(r1.data.张三[0].score).toBe(90)
    expect(r2.data.张三[0].score).toBe(60)
  })

  it('同参数重复查询仍命中缓存(回归锚)', async () => {
    mocks.getClassGrades.mockResolvedValueOnce({})
    await invokeRegisteredHandler('academic:get-class-grades', event, [['张三'], 'ex1', 's1'])
    await invokeRegisteredHandler('academic:get-class-grades', event, [['张三'], 'ex1', 's1'])
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(1)
  })

  it('全科缺省与真实科目 all 不互串(batch89 回归锚)', async () => {
    mocks.getClassGrades.mockResolvedValueOnce({}).mockResolvedValueOnce({})
    await invokeRegisteredHandler('academic:get-class-grades', event, [['张三'], 'ex1'])
    await invokeRegisteredHandler('academic:get-class-grades', event, [['张三'], 'ex1', 'all'])
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(2)
  })
})
