// =============================================================
// batch 84 — eaa_import_grades exam_date 须为真实 YYYY-MM-DD
// 缺陷: 直传 params.exam_date?.trim() 无格式校验,模型幻觉
// '2026-13-99'/'昨天' 落盘 → 学业页排序/筛选错乱。
// 契约: 非法日期在建考试前拒绝(与越界分数预校验同口径)。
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
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/eaa-grade-import-date-test' } }))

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
  mocks.readExcelSheets.mockReturnValue([
    { name: 'Sheet1', matrix: [['姓名', '语文'], ['张三', '90']] },
  ])
})

describe('eaa_import_grades — exam_date 校验', () => {
  it.each(['2026-13-99', '昨天', '2026-5-1', '2026-02-30'])(
    '非法日期 %s: 建考试前拒绝',
    async (bad) => {
      await expect(
        importGradesTool.execute('tc', {
          excel_path: '/tmp/grades.xlsx',
          class_id: 'G7-3',
          exam_name: '月考',
          exam_date: bad,
          dry_run: false,
        }),
      ).rejects.toThrow()
      expect(mocks.createExam).not.toHaveBeenCalled()
      expect(mocks.batchSetGrades).not.toHaveBeenCalled()
    },
  )

  it('合法日期照常导入(回归锚)', async () => {
    await importGradesTool.execute('tc', {
      excel_path: '/tmp/grades.xlsx',
      class_id: 'G7-3',
      exam_name: '月考',
      exam_date: '2026-05-01',
      dry_run: false,
    })
    expect(mocks.createExam).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-05-01' }))
  })

  it('不传日期用今天(回归锚)', async () => {
    await importGradesTool.execute('tc', {
      excel_path: '/tmp/grades.xlsx',
      class_id: 'G7-3',
      exam_name: '月考',
      dry_run: false,
    })
    expect(mocks.createExam).toHaveBeenCalled()
  })
})
