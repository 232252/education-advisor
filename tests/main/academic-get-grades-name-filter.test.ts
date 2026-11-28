// =============================================================
// batch 142 — 单生成绩读取路径未过滤清洗撞名记录(隐私,batch66 漏网)
// safeName 把「阿依·古丽」「阿依 古丽」同洗落一文件,batch81 保证两条
// 并存;getClassGrades 已按 studentName 过滤(batch66),但 IPC get-grades
// 整文件返回 → 学生页/打印把他人分数串显给查询者。
// 契约: IPC 读取只返回本人记录;缓存命中路径同样过滤;服务层整文件
// 读取契约不变(写路径依赖)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getGrades: vi.fn() }))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: { getGrades: mocks.getGrades },
}))
vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TEMP || '/tmp'}/get-grades-filter-test` },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerAcademicGradeHandlers } = await import(
  '../../src/main/ipc/academic/grade-handlers'
)
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')
const { academicCache } = await import('../../src/main/ipc/academic/cache')

const event = {} as never
const A = '阿依·古丽'
const B = '阿依 古丽'

const MIXED = [
  { examId: 'ex1', subjectId: 'math', studentName: A, score: 70 },
  { examId: 'ex1', subjectId: 'math', studentName: B, score: 99 },
]

beforeEach(() => {
  vi.clearAllMocks()
  academicCache.grades.clear()
  registerAcademicGradeHandlers()
})

describe('academic:get-grades — 撞名读取只返回本人', () => {
  it('查询 A 不含 B 的记录', async () => {
    mocks.getGrades.mockResolvedValue(MIXED)
    const r = (await invokeRegisteredHandler('academic:get-grades', event, [A])) as {
      success: boolean
      data: Array<{ studentName: string; score: number }>
    }
    expect(r.success).toBe(true)
    expect(r.data).toHaveLength(1)
    expect(r.data[0].studentName).toBe(A)
    expect(r.data[0].score).toBe(70)
  })

  it('缓存命中路径同样过滤(第二次查询不串显)', async () => {
    mocks.getGrades.mockResolvedValue(MIXED)
    await invokeRegisteredHandler('academic:get-grades', event, [A])
    const r2 = (await invokeRegisteredHandler('academic:get-grades', event, [A])) as {
      success: boolean
      data: Array<{ studentName: string }>
    }
    expect(mocks.getGrades).toHaveBeenCalledTimes(1)
    expect(r2.data.every((g) => g.studentName === A)).toBe(true)
    expect(r2.data).toHaveLength(1)
  })

  it('无撞名时行为不变(回归锚)', async () => {
    mocks.getGrades.mockResolvedValue([
      { examId: 'ex1', subjectId: 'math', studentName: '张三', score: 90 },
    ])
    const r = (await invokeRegisteredHandler('academic:get-grades', event, ['张三'])) as {
      success: boolean
      data: Array<{ score: number }>
    }
    expect(r.success).toBe(true)
    expect(r.data).toHaveLength(1)
    expect(r.data[0].score).toBe(90)
  })
})