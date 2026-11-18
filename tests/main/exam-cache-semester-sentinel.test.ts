// =============================================================
// batch 97 — listExams 缓存键 semester 哨兵 'all' 与真实学期碰撞
// (batch89 getClassGrades 同型漏网) 键 = semester ?? 'all':
// 先查 semester='all' 的真实学期(服务返回 []),再查全量(无参)
// 命中同键 → 学业页考试列表为空直至 TTL/失效。
// 契约: 全量与名为 'all' 的学期查询各自落服务;重复查询仍命中缓存。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ listExams: vi.fn() }))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: {
    listExams: mocks.listExams,
    createExam: vi.fn(),
    deleteExam: vi.fn(),
  },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/exam-sentinel-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerAcademicExamHandlers } = await import('../../src/main/ipc/academic/exam-handlers')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')
const { academicCache } = await import('../../src/main/ipc/academic/cache')

const event = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  academicCache.exams.clear()
  registerAcademicExamHandlers()
})

describe('listExams 缓存键 — semester 哨兵', () => {
  it("名为 'all' 的学期查询与全量查询不共享缓存", async () => {
    mocks.listExams
      .mockResolvedValueOnce([]) // semester='all' 的真实学期(空)
      .mockResolvedValueOnce([{ id: 'ex-1', name: '期中', date: '2026-11-01' }]) // 全量

    const r1 = (await invokeRegisteredHandler('academic:list-exams', event, ['all'])) as {
      success: boolean
      data: unknown[]
    }
    const r2 = (await invokeRegisteredHandler('academic:list-exams', event, [])) as {
      success: boolean
      data: unknown[]
    }
    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    expect(mocks.listExams).toHaveBeenCalledTimes(2)
    expect(r1.data).toEqual([])
    expect(r2.data).toHaveLength(1)
  })

  it('同参数重复查询仍命中缓存(回归锚)', async () => {
    mocks.listExams.mockResolvedValueOnce([])
    await invokeRegisteredHandler('academic:list-exams', event, ['2026秋'])
    await invokeRegisteredHandler('academic:list-exams', event, ['2026秋'])
    expect(mocks.listExams).toHaveBeenCalledTimes(1)
  })

  it('全量重复查询仍命中缓存(回归锚)', async () => {
    mocks.listExams.mockResolvedValueOnce([])
    await invokeRegisteredHandler('academic:list-exams', event, [])
    await invokeRegisteredHandler('academic:list-exams', event, [])
    expect(mocks.listExams).toHaveBeenCalledTimes(1)
  })
})