// =============================================================
// batch 172 — eaa_import_grades 写成绩失败会留下孤儿考试
//
// 缺陷:工具先 academicService.createExam(立即落盘)再 batchSetGrades。
// 写成绩这一步失败(磁盘满/db 抖动/被占用)时考试已存在、成绩一条没有;
// 教师按提示重试 → 又建一个同名考试 —— 成绩表反复导入会累积一串空考试,
// 污染学业页列表/学期筛选,且没有界面入口能删(只能进设置深处或手动改文件)。
// batch67 只挡了"建考试前的校验失败",没挡"写入阶段的失败"。
//
// 契约:写成绩失败时必须回滚刚刚创建的考试(级联删掉可能的部分成绩),
// 错误文案说明"已回滚、数据未变";回滚也失败时把残留考试 id 告诉教师。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createExam: vi.fn(),
  batchSetGrades: vi.fn(),
  deleteExam: vi.fn(),
  getConfig: vi.fn(),
  classList: vi.fn(),
  eaaExecute: vi.fn(),
  profileGet: vi.fn(),
  invalidateExams: vi.fn(),
  invalidateGrades: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('@main/services/llm-contracts', () => ({}))
vi.mock('../../src/main/ipc/academic/cache', () => ({
  invalidateOnExamsWrite: mocks.invalidateExams,
  invalidateOnGradesWrite: mocks.invalidateGrades,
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
vi.mock('../../src/main/services/academic-service', () => ({
  academicService: {
    createExam: mocks.createExam,
    batchSetGrades: mocks.batchSetGrades,
    deleteExam: mocks.deleteExam,
    getConfig: mocks.getConfig,
  },
}))
vi.mock('../../src/main/ipc/students/excel-import', () => ({
  validateExcelFilePath: () => ({ ok: true }),
  readExcelSheets: () => [{ name: '成绩', matrix: [['姓名', '语文'], ['张三', 88]] }],
}))
// 只测编排(建考试→写成绩→失败回滚),解析/对号用固定结果
vi.mock('@shared/grade-sheet', () => ({
  parseGradeSheetMatrix: () => ({
    rows: [{ row: 2, name: '张三', scores: { chinese: 88 }, warnings: [] }],
    errors: [],
  }),
  matchGradeRowsToRoster: () => ({
    matched: [{ row: 2, name: '张三', matchedName: '张三', scores: { chinese: 88 }, warnings: [] }],
    unmatched: [],
  }),
}))

const { importGradesTool } = await import('../../src/main/services/eaa/tools/grade-import-tools')

const EXEC_ARGS = {
  excel_path: 'C:/tmp/成绩.xlsx',
  class_id: 'G12-5',
  exam_name: '2026春第一次月考',
  exam_date: '2026-03-01',
} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classList.mockReturnValue([{ id: 'c1', class_id: 'G12-5', name: '高三5班' }])
  mocks.eaaExecute.mockResolvedValue({
    success: true,
    data: { students: [{ name: '张三', class_id: 'G12-5' }] },
  })
  mocks.profileGet.mockResolvedValue({})
  mocks.getConfig.mockResolvedValue({ subjects: [{ id: 'chinese', fullMark: 100 }] })
  mocks.createExam.mockResolvedValue({ id: 'exam-1', name: '2026春第一次月考' })
  mocks.batchSetGrades.mockResolvedValue(1)
  mocks.deleteExam.mockResolvedValue(undefined)
})

describe('eaa_import_grades — 写成绩失败的回滚', () => {
  it('batchSetGrades 抛错:回滚刚创建的考试,文案说明数据未变', async () => {
    mocks.batchSetGrades.mockRejectedValueOnce(new Error('disk full'))

    let message = ''
    try {
      await importGradesTool.execute('call-1', EXEC_ARGS, undefined)
      throw new Error('应当失败')
    } catch (err) {
      message = err instanceof Error ? err.message : String(err)
    }

    expect(mocks.createExam).toHaveBeenCalledTimes(1)
    expect(mocks.deleteExam).toHaveBeenCalledWith('exam-1')
    expect(message).toContain('已回滚')
    expect(message).toContain('数据未变')
    expect(message).toContain('disk full')
  })

  it('回滚本身失败:文案给出残留考试 id,便于教师手动清理', async () => {
    mocks.batchSetGrades.mockRejectedValueOnce(new Error('disk full'))
    mocks.deleteExam.mockRejectedValueOnce(new Error('locked'))

    let message = ''
    try {
      await importGradesTool.execute('call-1', EXEC_ARGS, undefined)
      throw new Error('应当失败')
    } catch (err) {
      message = err instanceof Error ? err.message : String(err)
    }

    expect(message).toContain('回滚')
    expect(message).toContain('exam-1')
    expect(message).toContain('手动删除')
  })

  it('成功路径回归锚:不回滚,缓存失效照常', async () => {
    const result = (await importGradesTool.execute('call-1', EXEC_ARGS, undefined)) as {
      content: Array<{ text: string }>
    }
    expect(mocks.deleteExam).not.toHaveBeenCalled()
    expect(mocks.invalidateExams).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(result.content[0]?.text ?? '{}') as { dry_run?: boolean; written?: number }
    expect(payload.dry_run).toBe(false)
    expect(payload.written).toBe(1)
  })
})
