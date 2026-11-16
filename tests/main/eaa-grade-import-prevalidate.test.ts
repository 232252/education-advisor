// =============================================================
// batch 67 — eaa_import_grades 越界分数留下孤儿考试
// 先 createExam(立即落盘)再 batchSetGrades(才校验分数范围抛错),
// 无回滚:表中任一匹配行分数为负/超满分 → 导入报错但考试已建,
// 重试一次多一个空考试。契约: 建考试前预校验分数,越界拒建。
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
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/eaa-grade-import-prevalidate-test' } }))

const { importGradesTool } = await import('../../src/main/services/eaa/tools/grade-import-tools')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classList.mockReturnValue([{ class_id: 'G7-3' }])
  mocks.validateExcelFilePath.mockReturnValue({ ok: true })
  mocks.eaaExecute.mockResolvedValue({
    success: true,
    data: { students: [{ name: '张三', entity_id: 'e1', class_id: 'G7-3' }] },
  })
  mocks.profileGet.mockResolvedValue({})
  mocks.getConfig.mockResolvedValue({ subjects: [{ id: 'chinese', fullMark: 100 }] })
  mocks.createExam.mockResolvedValue({ id: 'exam-1', name: '月考' })
  mocks.batchSetGrades.mockResolvedValue(1)
})

describe('eaa_import_grades — 越界分数预校验', () => {
  it('负分: 建考试前拒绝(不留孤儿考试)', async () => {
    mocks.readExcelSheets.mockReturnValue([
      { name: 'Sheet1', matrix: [['姓名', '语文'], ['张三', '-5']] },
    ])
    await expect(
      importGradesTool.execute('tc', {
        excel_path: '/tmp/grades.xlsx',
        class_id: 'G7-3',
        exam_name: '月考',
        dry_run: false,
      }),
    ).rejects.toThrow()
    expect(mocks.createExam).not.toHaveBeenCalled()
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
  })

  it('超满分: 建考试前拒绝(不留孤儿考试)', async () => {
    mocks.readExcelSheets.mockReturnValue([
      { name: 'Sheet1', matrix: [['姓名', '语文'], ['张三', '200']] },
    ])
    await expect(
      importGradesTool.execute('tc', {
        excel_path: '/tmp/grades.xlsx',
        class_id: 'G7-3',
        exam_name: '月考',
        dry_run: false,
      }),
    ).rejects.toThrow()
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('合法分数照常导入(不回归)', async () => {
    mocks.readExcelSheets.mockReturnValue([
      { name: 'Sheet1', matrix: [['姓名', '语文'], ['张三', '90']] },
    ])
    await importGradesTool.execute('tc', {
      excel_path: '/tmp/grades.xlsx',
      class_id: 'G7-3',
      exam_name: '月考',
      dry_run: false,
    })
    expect(mocks.createExam).toHaveBeenCalled()
    expect(mocks.batchSetGrades).toHaveBeenCalled()
  })
})