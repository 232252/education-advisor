// =============================================================
// getClassGrades 缓存键 — 名单含逗号时不得碰撞
// 旧键 sort().join(','): ["a,b","c"] 与 ["a","b,c"] 同键 "a,b,c",
// 第二组命中第一组缓存 → 返回另一班级的成绩。
// 期望: 不同名单集合键唯一。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getClassGrades: vi.fn() }))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: { getClassGrades: mocks.getClassGrades },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/class-grades-cache-test' },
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

describe('getClassGrades 缓存键唯一性', () => {
  it('名单含逗号的不同集合不得共享缓存', async () => {
    mocks.getClassGrades
      .mockResolvedValueOnce({ 甲: [{ score: 1 }] })
      .mockResolvedValueOnce({ 乙: [{ score: 2 }] })

    const r1 = (await invokeRegisteredHandler('academic:get-class-grades', event, [
      ['a,b', 'c'],
      'exam-1',
    ])) as { success: boolean; data: unknown }
    const r2 = (await invokeRegisteredHandler('academic:get-class-grades', event, [
      ['a', 'b,c'],
      'exam-1',
    ])) as { success: boolean; data: unknown }

    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    // 两组名单不同,必须各自查询,不得命中彼此缓存
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(2)
    expect(r2.data).toEqual({ 乙: [{ score: 2 }] })
  })

  it('同集合不同顺序仍命中缓存(排序归一)', async () => {
    mocks.getClassGrades.mockResolvedValueOnce({ 甲: [{ score: 1 }] })
    await invokeRegisteredHandler('academic:get-class-grades', event, [['a', 'b'], 'exam-1'])
    await invokeRegisteredHandler('academic:get-class-grades', event, [['b', 'a'], 'exam-1'])
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(1)
  })
})