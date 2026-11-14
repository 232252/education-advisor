// =============================================================
// eaa_import_grades — 写后必须失效学业缓存
// 对照 IPC 路径(grading-handlers/autoPublish/eaa_set_grade)都失效;
// 此工具裸调 createExam+batchSetGrades 后直接返回,UI 5s TTL 内
// 刷新会命中旧 exams/grades 缓存,新考试/分数不可见。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createExam: vi.fn(),
  batchSetGrades: vi.fn(),
  getConfig: vi.fn(),
  classList: vi.fn(),
  eaaExecute: vi.fn(),
  profileGet: vi.fn(),
  readExcelSheets: vi.fn(),
  validateExcelFilePath: vi.fn(),
}))

vi.mock('../../src/main/services/academic-service', () => ({
  academicService: {
    createExam: mocks.createExam,
    batchSetGrades: mocks.batchSetGrades,
    getConfig: mocks.getConfig,
  },
}))
vi.mock('../../src/main/services/class-service', () => ({
  classService: { list: mocks.classList },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.eaaExecute },
}))
vi.mock('../../src/main/services/profile-service', () => ({
  profileService: { get: mocks.profileGet },
}))
vi.mock('../../src/main/ipc/students/excel-import', () => ({
  readExcelSheets: mocks.readExcelSheets,
  validateExcelFilePath: mocks.validateExcelFilePath,
}))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/eaa-grade-import-cache-test' } }))

const { importGradesTool } = await import('../../src/main/services/eaa/tools/grade-import-tools')
const { academicCache } = await import('../../src/main/ipc/academic/cache')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classList.mockReturnValue([{ class_id: 'G7-3' }])
  mocks.validateExcelFilePath.mockReturnValue({ ok: true })
  mocks.readExcelSheets.mockReturnValue([
    { name: 'Sheet1', matrix: [['姓名', '语文'], ['张三', '90']] },
  ])
  mocks.eaaExecute.mockResolvedValue({
    success: true,
    data: { students: [{ name: '张三', entity_id: 'e1', class_id: 'G7-3' }] },
  })
  mocks.profileGet.mockResolvedValue({})
  mocks.getConfig.mockResolvedValue({ subjects: [{ id: 'chinese', fullMark: 100 }] })
  mocks.createExam.mockResolvedValue({ id: 'exam-1', name: '月考' })
  mocks.batchSetGrades.mockResolvedValue(1)
  // 预填缓存,模拟 UI 刚读过
  academicCache.exams.set('all', [{ id: 'old' }] as never)
  academicCache.grades.set('张三', [{ score: 1 }] as never)
})

describe('eaa_import_grades — 写后缓存失效', () => {
  it('导入成功后 exams/grades 缓存必须被清', async () => {
    await importGradesTool.execute('tc', {
      excel_path: '/tmp/grades.xlsx',
      class_id: 'G7-3',
      exam_name: '月考',
      dry_run: false,
    })
    expect(mocks.batchSetGrades).toHaveBeenCalled()
    expect(academicCache.exams.get('all')).toBeNull()
    expect(academicCache.grades.get('张三')).toBeNull()
  })

  it('dry_run 不写入也不清缓存', async () => {
    await importGradesTool.execute('tc', {
      excel_path: '/tmp/grades.xlsx',
      class_id: 'G7-3',
      exam_name: '月考',
      dry_run: true,
    })
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
    expect(academicCache.exams.get('all')).toBeDefined()
  })
})