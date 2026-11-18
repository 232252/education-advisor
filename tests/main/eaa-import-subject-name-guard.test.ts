// =============================================================
// batch 107 — eaa_import_grades 幽灵科目/空白考试名落盘
// ① subject_id 未对照 config.subjects: 幻觉科目('maths')按兜底
//    满分100建考试写分,事后 eaa_set_grade resolveSubject 拒该科目
//    工具层无法改分。② exam_name.trim() 无非空守卫,IPC 路径拒空名
//    工具路径绕过。契约: 未知科目/空白考试名建考前拒绝。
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
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/eaa-import-subject-guard-test' } }))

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

describe('eaa_import_grades — 科目/考试名守卫', () => {
  it('幻觉科目 maths 建考前拒绝(缺陷形态: 兜底满分100落盘后无法改分)', async () => {
    mocks.readExcelSheets.mockReturnValue([
      { name: 'Sheet1', matrix: [['姓名', '分数'], ['张三', '90']] },
    ])
    await expect(
      importGradesTool.execute('tc', {
        excel_path: '/tmp/grades.xlsx',
        class_id: 'G7-3',
        exam_name: '月考',
        subject_id: 'maths',
        dry_run: false,
      }),
    ).rejects.toThrow(/科目|maths/)
    expect(mocks.createExam).not.toHaveBeenCalled()
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
  })

  it('空白考试名拒绝(缺陷形态: 空名考试落盘)', async () => {
    mocks.readExcelSheets.mockReturnValue([
      { name: 'Sheet1', matrix: [['姓名', '语文'], ['张三', '90']] },
    ])
    await expect(
      importGradesTool.execute('tc', {
        excel_path: '/tmp/grades.xlsx',
        class_id: 'G7-3',
        exam_name: '   ',
        dry_run: false,
      }),
    ).rejects.toThrow(/考试名|exam_name/)
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('已知科目+合法考试名照常(回归锚)', async () => {
    mocks.readExcelSheets.mockReturnValue([
      { name: 'Sheet1', matrix: [['姓名', '分数'], ['张三', '90']] },
    ])
    await importGradesTool.execute('tc', {
      excel_path: '/tmp/grades.xlsx',
      class_id: 'G7-3',
      exam_name: '月考',
      subject_id: 'chinese',
      dry_run: false,
    })
    expect(mocks.createExam).toHaveBeenCalled()
    expect(mocks.batchSetGrades).toHaveBeenCalled()
  })

  it('表头科目列不在 config 仍按既有口径(回归锚: 语文别名解析)', async () => {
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
  })
})
