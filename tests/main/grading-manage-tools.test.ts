// =============================================================
// 对话里的批改管理工具(ADR 0023, 能力域 grading_write):
// 改任务信息 / 改量规 / 归组 / 合并多页 / 开批 / 重批 / 中止 / 导出到会话产出 / 删除任务
//
// 契约: 工具复用页面已经在用的服务函数, 自己只做入参整理与「什么时候必须教师点击」:
//   - 删除任务、已批过的日常作业改量规(结果作废): 每次都等教师点击(删除类, 不能委托);
//   - 极致档位的开批 / 重批: 等费用确认;
//   - 其余不弹框。模型没有 confirm 参数可以代替这些点击。
// =============================================================

import type { GradingTask } from '@shared/types'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { tempDirAsync } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({
  getTask: vi.fn(),
  updateTask: vi.fn(),
  replaceHomeworkRubric: vi.fn(),
  assignPaper: vi.fn(),
  appendPaperPages: vi.fn(),
  deleteTask: vi.fn(),
  setStatus: vi.fn(),
  startGrading: vi.fn(),
  regradePapers: vi.fn(),
  abortGrading: vi.fn(() => false),
  isGradingActive: vi.fn(() => false),
  loadRoster: vi.fn(async (): Promise<{ name: string; aliases?: string[] }[]> => []),
  buildSummaryCsv: vi.fn(() => 'name,total\n张三,90\n'),
  renderAnnotatedPdf: vi.fn(async () => Buffer.from('%PDF-1.4 fake')),
  dataDir: '',
}))

vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: {
    getTask: mocks.getTask,
    updateTask: mocks.updateTask,
    replaceHomeworkRubric: mocks.replaceHomeworkRubric,
    assignPaper: mocks.assignPaper,
    appendPaperPages: mocks.appendPaperPages,
    deleteTask: mocks.deleteTask,
    setStatus: mocks.setStatus,
  },
}))
vi.mock('../../src/main/services/grading/grading-pipeline', () => ({
  startGrading: mocks.startGrading,
  regradePapers: mocks.regradePapers,
  abortGrading: mocks.abortGrading,
  isGradingActive: mocks.isGradingActive,
}))
vi.mock('../../src/main/services/grading/autopilot', () => ({ loadRoster: mocks.loadRoster }))
vi.mock('../../src/main/services/grading/summary-export', () => ({
  buildSummaryCsv: mocks.buildSummaryCsv,
}))
vi.mock('../../src/main/services/print-service', async (importOriginal) => ({
  // 文件名清理用真的;只换掉要开隐藏窗口渲染的那一个
  ...(await importOriginal<typeof import('../../src/main/services/print-service')>()),
  printService: { renderAnnotatedPdf: mocks.renderAnnotatedPdf },
}))
vi.mock('../../src/main/services/paths', () => ({ resolveAppDataDir: () => mocks.dataDir }))

import { runWithHostCallContext } from '../../src/main/ipc/handle'
import { gradingManageTools } from '../../src/main/services/eaa/tools/grading-manage-tools'
import {
  resetTeacherConfirmForTests,
  resolveTeacherConfirm,
  setTeacherConfirmSender,
  type TeacherConfirmRequest,
} from '../../src/main/services/teacher-confirm'

const byName = Object.fromEntries(gradingManageTools.map((tool) => [tool.name, tool])) as Record<
  string,
  (typeof gradingManageTools)[number]
>
const run = (name: string, params: unknown, where?: { sessionId?: string }) =>
  runWithHostCallContext({ principal: 'teacher', clientId: 'c1', ...where }, () =>
    byName[name]?.execute('call-1', params as never, undefined),
  ) as ReturnType<(typeof gradingManageTools)[number]['execute']>

const RUBRIC = [{ id: 'q-1', title: '一、选择题', fullMark: 40, order: 1 }]

function paper(id: string, studentName: string | null, over: Record<string, unknown> = {}) {
  return {
    id,
    studentName,
    status: studentName === null ? 'unassigned' : 'pending',
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: `2026-12-10T00:00:0${id.slice(-1)}.000Z`,
    ...over,
  }
}

function makeTask(over: Record<string, unknown> = {}): GradingTask {
  return {
    id: 'grading-1',
    name: '周测',
    semester: '2026-2027-1',
    className: '一班',
    status: 'ready',
    gradingStrategy: 'standard',
    kind: 'exam',
    rubric: RUBRIC,
    papers: [paper('p-1', '张三'), paper('p-2', null), paper('p-3', null)],
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...over,
  } as unknown as GradingTask
}

/** 教师怎么答下一次确认: 记下请求, 再回传 */
function teacherAnswers(accepted: boolean) {
  const requests: TeacherConfirmRequest[] = []
  setTeacherConfirmSender((req) => {
    requests.push(req)
    resolveTeacherConfirm(req.id, accepted)
  })
  return requests
}

let dataDir = ''
beforeAll(async () => {
  dataDir = await tempDirAsync('ea-grading-manage-tools-', { scope: 'file' })
  mocks.dataDir = dataDir
})
beforeEach(() => {
  vi.clearAllMocks()
  mocks.isGradingActive.mockReturnValue(false)
  mocks.abortGrading.mockReturnValue(false)
  mocks.loadRoster.mockResolvedValue([])
  mocks.getTask.mockResolvedValue(makeTask())
  mocks.updateTask.mockImplementation(async (_id: string, patch: Record<string, unknown>) => ({
    ...makeTask(),
    ...patch,
  }))
  mocks.replaceHomeworkRubric.mockImplementation(async (_id: string, rubric: unknown) => ({
    ...makeTask(),
    rubric,
  }))
  mocks.assignPaper.mockImplementation(async (_id: string, paperId: string, studentName: string | null) =>
    makeTask({
      papers: [paper(paperId, studentName), paper('p-2', null)],
    }),
  )
  mocks.appendPaperPages.mockResolvedValue(makeTask({ papers: [paper('p-1', '张三')] }))
  mocks.setStatus.mockImplementation(async (_id: string, status: string) => ({ ...makeTask(), status }))
})
afterEach(() => {
  resetTeacherConfirmForTests()
})

const expectNoConfirm = () => {
  let pushed = 0
  setTeacherConfirmSender(() => {
    pushed += 1
  })
  return () => expect(pushed).toBe(0)
}

describe('九个工具的名字与 schema', () => {
  it('没有 confirm / extreme_confirmed 这类能让模型自称「教师点过了」的参数', () => {
    expect(Object.keys(byName).sort()).toEqual([
      'eaa_grading_abort',
      'eaa_grading_assign_paper',
      'eaa_grading_delete_task',
      'eaa_grading_export',
      'eaa_grading_merge_papers',
      'eaa_grading_regrade',
      'eaa_grading_start',
      'eaa_grading_update_rubric',
      'eaa_grading_update_task',
    ])
    for (const tool of gradingManageTools) {
      const props = Object.keys((tool.parameters as { properties: Record<string, unknown> }).properties)
      expect(props, tool.name).not.toContain('confirm')
      expect(props, tool.name).not.toContain('extreme_confirmed')
    }
  })
})

describe('eaa_grading_update_task — 改任务信息', () => {
  it('名称 / 班级 / 日期 / 松紧 / 作业要求翻成任务字段交给服务', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ kind: 'homework' }))
    const noConfirm = expectNoConfirm()
    await run('eaa_grading_update_task', {
      task_id: 'grading-1',
      name: '第八周周测',
      class_name: '二班',
      exam_date: '2026-11-20',
      grading_mode: 'strict',
      homework_brief: '课本第 12 页 1–5 题',
    })
    expect(mocks.updateTask).toHaveBeenCalledWith('grading-1', {
      name: '第八周周测',
      className: '二班',
      examDate: '2026-11-20',
      gradingMode: 'strict',
      homeworkBrief: '课本第 12 页 1–5 题',
    })
    noConfirm()
  })

  it('一个要改的字段都没给 → 报错,不写', async () => {
    await expect(run('eaa_grading_update_task', { task_id: 'grading-1' })).rejects.toThrow('没有要修改的内容')
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })

  it('考试卷没有「作业要求」: 给了就报错,别的内容也不写', async () => {
    await expect(
      run('eaa_grading_update_task', { task_id: 'grading-1', homework_brief: '随便', name: '新名' }),
    ).rejects.toThrow('日常作业')
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })

  it('服务拒绝(比如批改进行中): 原话抛出,不吞', async () => {
    mocks.updateTask.mockRejectedValueOnce(new Error('AI 批改进行中,任务不可编辑'))
    await expect(
      run('eaa_grading_update_task', { task_id: 'grading-1', name: '新名' }),
    ).rejects.toThrow('AI 批改进行中,任务不可编辑')
  })
})

describe('eaa_grading_update_rubric — 改量规', () => {
  it('考试卷还没批: 直接改,不弹确认', async () => {
    const noConfirm = expectNoConfirm()
    await run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: RUBRIC })
    expect(mocks.updateTask).toHaveBeenCalledWith('grading-1', { rubric: RUBRIC })
    expect(mocks.replaceHomeworkRubric).not.toHaveBeenCalled()
    noConfirm()
  })

  it('考试卷已经有批改结果: 服务说量规锁定,原话抛出(不另开后门)', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ status: 'review' }))
    mocks.updateTask.mockRejectedValueOnce(new Error('已有批改结果,量规锁定(如需修改请新建任务)'))
    await expect(run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: RUBRIC })).rejects.toThrow(
      '量规锁定',
    )
    expect(mocks.replaceHomeworkRubric).not.toHaveBeenCalled()
  })

  it('日常作业还没有任何批改结果: 换标准即可,不弹确认', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ kind: 'homework' }))
    const noConfirm = expectNoConfirm()
    await run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: RUBRIC })
    expect(mocks.replaceHomeworkRubric).toHaveBeenCalledWith('grading-1', RUBRIC)
    expect(mocks.updateTask).not.toHaveBeenCalled()
    noConfirm()
  })

  it('日常作业已经有批改结果(哪怕中止后回到就绪): 每次都等教师点击,确认后才换标准', async () => {
    mocks.getTask.mockResolvedValue(
      makeTask({
        kind: 'homework',
        status: 'ready',
        papers: [paper('p-1', '张三', { status: 'graded', ai: { total: 90 } }), paper('p-2', null)],
      }),
    )
    const requests = teacherAnswers(true)
    const result = await run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: RUBRIC })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ kind: 'grading-write', canDelegate: false })
    expect(requests[0]?.detail).toContain('周测')
    expect(requests[0]?.detail).toContain('1 份')
    expect(requests[0]?.detail).toContain('作废')
    expect(mocks.replaceHomeworkRubric).toHaveBeenCalledWith('grading-1', RUBRIC)
    expect(result.content[0]).toMatchObject({ type: 'text' })
  })

  it('日常作业已批过、教师点取消: 量规与结果都不动', async () => {
    mocks.getTask.mockResolvedValue(
      makeTask({
        kind: 'homework',
        status: 'review',
        papers: [paper('p-1', '张三', { status: 'graded', ai: { total: 90 } })],
      }),
    )
    teacherAnswers(false)
    await expect(run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: RUBRIC })).rejects.toThrow(
      '没有做任何更改',
    )
    expect(mocks.replaceHomeworkRubric).not.toHaveBeenCalled()
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })

  it('批改进行中: 报错,不弹确认', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ status: 'grading' }))
    const noConfirm = expectNoConfirm()
    await expect(run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: RUBRIC })).rejects.toThrow(
      '批改进行中',
    )
    noConfirm()
  })

  // 真实窗口走写照出来的: 参数说明里 order 是可选的, 模型照说明不填; 服务层的量规校验却要求数字 ——
  // 教师点了「确认」才看到「量规[0].order 必须为数字」, 白点一次。先补默认值、先校验, 再谈确认。
  it('量规没写 order(参数说明里是可选的): 按先后顺序补成 1、2…, 写了的保留', async () => {
    mocks.getTask.mockResolvedValue(
      makeTask({
        kind: 'homework',
        status: 'review',
        papers: [paper('p-1', '张三', { status: 'graded', ai: { total: 90 } })],
      }),
    )
    teacherAnswers(true)
    await run('eaa_grading_update_rubric', {
      task_id: 'grading-1',
      rubric: [
        { id: 'q-1', title: '一、口算', fullMark: 50 },
        { id: 'q-2', title: '二、应用题', fullMark: 50, referenceAnswer: '列式 25 分' },
        { id: 'q-3', title: '三、附加题', fullMark: 10, order: 9 },
      ],
    })
    expect(mocks.replaceHomeworkRubric).toHaveBeenCalledWith('grading-1', [
      { id: 'q-1', title: '一、口算', fullMark: 50, order: 1 },
      { id: 'q-2', title: '二、应用题', fullMark: 50, referenceAnswer: '列式 25 分', order: 2 },
      { id: 'q-3', title: '三、附加题', fullMark: 10, order: 9 },
    ])
  })

  it('量规不合法(不是正数 / id 重复 / 标题为空 / 一道题都没有): 先报错, 不弹确认、不碰任务', async () => {
    mocks.getTask.mockResolvedValue(
      makeTask({
        kind: 'homework',
        status: 'review',
        papers: [paper('p-1', '张三', { status: 'graded', ai: { total: 90 } })],
      }),
    )
    const noConfirm = expectNoConfirm()
    await expect(
      run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: [{ id: 'q-1', title: '一', fullMark: 0 }] }),
    ).rejects.toThrow('fullMark 必须为正数')
    await expect(
      run('eaa_grading_update_rubric', {
        task_id: 'grading-1',
        rubric: [
          { id: 'q-1', title: '一', fullMark: 10 },
          { id: 'q-1', title: '二', fullMark: 10 },
        ],
      }),
    ).rejects.toThrow('id 重复')
    await expect(
      run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: [{ id: 'q-1', title: ' ', fullMark: 10 }] }),
    ).rejects.toThrow('title 必须非空')
    await expect(run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: [] })).rejects.toThrow(
      '不能没有题目',
    )
    noConfirm()
    expect(mocks.replaceHomeworkRubric).not.toHaveBeenCalled()
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })

  it('考试卷: 不合法的量规同样先报错, 不交给服务', async () => {
    const noConfirm = expectNoConfirm()
    await expect(
      run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: [{ id: 'q-1', title: '', fullMark: 10 }] }),
    ).rejects.toThrow('title 必须非空')
    await expect(run('eaa_grading_update_rubric', { task_id: 'grading-1', rubric: [] })).rejects.toThrow(
      '不能没有题目',
    )
    noConfirm()
    expect(mocks.updateTask).not.toHaveBeenCalled()
  })
})

describe('eaa_grading_assign_paper — 归组', () => {
  it('把一份卷归给学生 / 取消归属', async () => {
    const noConfirm = expectNoConfirm()
    await run('eaa_grading_assign_paper', { task_id: 'grading-1', paper_id: 'p-2', student_name: '李四' })
    expect(mocks.assignPaper).toHaveBeenCalledWith('grading-1', 'p-2', '李四')
    await run('eaa_grading_assign_paper', { task_id: 'grading-1', paper_id: 'p-1', student_name: null })
    expect(mocks.assignPaper).toHaveBeenLastCalledWith('grading-1', 'p-1', null)
    noConfirm()
  })

  it('批改进行中不能归组', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ status: 'grading' }))
    await expect(
      run('eaa_grading_assign_paper', { task_id: 'grading-1', paper_id: 'p-2', student_name: '李四' }),
    ).rejects.toThrow('批改进行中')
    expect(mocks.assignPaper).not.toHaveBeenCalled()
  })

  it('已经批改过的卷不改归属(分数是别人的)', async () => {
    mocks.getTask.mockResolvedValue(
      makeTask({ status: 'review', papers: [paper('p-1', '张三', { status: 'graded', ai: { total: 90 } })] }),
    )
    await expect(
      run('eaa_grading_assign_paper', { task_id: 'grading-1', paper_id: 'p-1', student_name: '李四' }),
    ).rejects.toThrow('已经批改过')
    expect(mocks.assignPaper).not.toHaveBeenCalled()
  })

  it('目标学生名下已有一份没批的卷: 默认不动,说明可以并入或另立', async () => {
    await expect(
      run('eaa_grading_assign_paper', { task_id: 'grading-1', paper_id: 'p-2', student_name: '张三' }),
    ).rejects.toThrow("张三")
    expect(mocks.assignPaper).not.toHaveBeenCalled()
    expect(mocks.appendPaperPages).not.toHaveBeenCalled()
  })

  it('同一学生、on_duplicate=merge: 续页并入那份卷,不另立', async () => {
    await run('eaa_grading_assign_paper', {
      task_id: 'grading-1',
      paper_id: 'p-2',
      student_name: '张三',
      on_duplicate: 'merge',
    })
    expect(mocks.appendPaperPages).toHaveBeenCalledWith('grading-1', 'p-1', 'p-2')
    expect(mocks.assignPaper).not.toHaveBeenCalled()
  })

  it('同一学生、on_duplicate=separate: 另立一份', async () => {
    await run('eaa_grading_assign_paper', {
      task_id: 'grading-1',
      paper_id: 'p-2',
      student_name: '张三',
      on_duplicate: 'separate',
    })
    expect(mocks.assignPaper).toHaveBeenCalledWith('grading-1', 'p-2', '张三')
    expect(mocks.appendPaperPages).not.toHaveBeenCalled()
  })

  it('卷不存在: 报错', async () => {
    await expect(
      run('eaa_grading_assign_paper', { task_id: 'grading-1', paper_id: 'p-99', student_name: '李四' }),
    ).rejects.toThrow('p-99')
  })
})

describe('eaa_grading_merge_papers — 多页归组', () => {
  it('把 source 卷的页面并入 anchor 卷', async () => {
    const noConfirm = expectNoConfirm()
    await run('eaa_grading_merge_papers', { task_id: 'grading-1', anchor_id: 'p-1', source_id: 'p-2' })
    expect(mocks.appendPaperPages).toHaveBeenCalledWith('grading-1', 'p-1', 'p-2')
    noConfirm()
  })
})

describe('eaa_grading_start — 开批', () => {
  it('就绪的任务: 参数里的名单与班级名单合并后交给管线(未归组的卷在作业里认人)', async () => {
    mocks.loadRoster.mockResolvedValue([{ name: '张三', aliases: ['小张'] }])
    const noConfirm = expectNoConfirm()
    await run('eaa_grading_start', {
      task_id: 'grading-1',
      roster: [{ name: '张三', aliases: ['张三丰'] }, { name: '李四' }],
    })
    expect(mocks.startGrading).toHaveBeenCalledWith(
      'grading-1',
      null,
      [
        { name: '张三', aliases: ['张三丰', '小张'] },
        { name: '李四', aliases: undefined },
      ],
      { autoPublish: true },
    )
    expect(mocks.setStatus).not.toHaveBeenCalled()
    noConfirm()
  })

  it('auto_publish=false 原样透传', async () => {
    await run('eaa_grading_start', { task_id: 'grading-1', auto_publish: false })
    expect(mocks.startGrading).toHaveBeenCalledWith('grading-1', null, [], { autoPublish: false })
  })

  it('草稿里已经有卷: 先置就绪再开批', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ status: 'draft' }))
    await run('eaa_grading_start', { task_id: 'grading-1' })
    expect(mocks.setStatus).toHaveBeenCalledWith('grading-1', 'ready')
    expect(mocks.startGrading).toHaveBeenCalled()
  })

  it('草稿里一份卷都没有: 报错,不置就绪', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ status: 'draft', papers: [] }))
    await expect(run('eaa_grading_start', { task_id: 'grading-1' })).rejects.toThrow('还没有导入')
    expect(mocks.setStatus).not.toHaveBeenCalled()
    expect(mocks.startGrading).not.toHaveBeenCalled()
  })

  it('正在批改中: 报错', async () => {
    mocks.isGradingActive.mockReturnValue(true)
    await expect(run('eaa_grading_start', { task_id: 'grading-1' })).rejects.toThrow('正在批改')
    expect(mocks.startGrading).not.toHaveBeenCalled()
  })

  it('极致档位: 先等费用确认;教师取消则不开批、状态不变', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ gradingStrategy: 'extreme' }))
    const requests = teacherAnswers(false)
    await expect(run('eaa_grading_start', { task_id: 'grading-1' })).rejects.toThrow('极致 AI 模式')
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      kind: 'extreme-grading',
      canDelegate: false,
      // 写明要批几份: 教师看得出这次极致档位要花在多少卷上
      detail: '周测(开批 3 份)',
    })
    expect(mocks.startGrading).not.toHaveBeenCalled()
    expect(mocks.setStatus).not.toHaveBeenCalled()
  })

  it('极致档位、教师确认后才开批', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ gradingStrategy: 'extreme' }))
    teacherAnswers(true)
    await run('eaa_grading_start', { task_id: 'grading-1' })
    expect(mocks.startGrading).toHaveBeenCalled()
  })
})

describe('eaa_grading_regrade — 重批', () => {
  it('对指定的卷重改;日常作业之外的说明照旧提示重新发布', async () => {
    const noConfirm = expectNoConfirm()
    const result = await run('eaa_grading_regrade', { task_id: 'grading-1', paper_ids: ['p-1'] })
    expect(mocks.regradePapers).toHaveBeenCalledWith('grading-1', ['p-1'], null)
    noConfirm()
    expect(JSON.stringify(result.content)).toContain('重新发布')
  })

  it('一份都没指定 → 报错', async () => {
    await expect(run('eaa_grading_regrade', { task_id: 'grading-1', paper_ids: [] })).rejects.toThrow()
    expect(mocks.regradePapers).not.toHaveBeenCalled()
  })

  it('极致档位: 先等费用确认;取消则不重改', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ gradingStrategy: 'extreme', status: 'review' }))
    const requests = teacherAnswers(false)
    await expect(run('eaa_grading_regrade', { task_id: 'grading-1', paper_ids: ['p-1'] })).rejects.toThrow()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ kind: 'extreme-grading', canDelegate: false })
    expect(mocks.regradePapers).not.toHaveBeenCalled()
  })
})

describe('eaa_grading_abort — 中止', () => {
  it('在跑: 中止', async () => {
    mocks.abortGrading.mockReturnValue(true)
    await run('eaa_grading_abort', { task_id: 'grading-1' })
    expect(mocks.abortGrading).toHaveBeenCalledWith('grading-1')
  })

  it('没在跑: 如实说,不报错', async () => {
    const result = await run('eaa_grading_abort', { task_id: 'grading-1' })
    expect(JSON.stringify(result.content)).toContain('false')
  })
})

describe('eaa_grading_delete_task — 删除任务(删除类,永远确认)', () => {
  it('先等教师点击;确认后才删', async () => {
    const requests = teacherAnswers(true)
    await run('eaa_grading_delete_task', { task_id: 'grading-1' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ kind: 'grading-write', canDelegate: false })
    expect(requests[0]?.detail).toContain('周测')
    expect(requests[0]?.detail).toContain('3 份')
    expect(mocks.deleteTask).toHaveBeenCalledWith('grading-1')
  })

  it('教师点取消: 不删', async () => {
    teacherAnswers(false)
    await expect(run('eaa_grading_delete_task', { task_id: 'grading-1' })).rejects.toThrow('没有做任何更改')
    expect(mocks.deleteTask).not.toHaveBeenCalled()
  })

  it('批改进行中: 报错并让人先中止,不弹确认也不删', async () => {
    mocks.isGradingActive.mockReturnValue(true)
    const noConfirm = expectNoConfirm()
    await expect(run('eaa_grading_delete_task', { task_id: 'grading-1' })).rejects.toThrow('先中止')
    noConfirm()
    expect(mocks.deleteTask).not.toHaveBeenCalled()
  })

  it('已经发布过成绩的任务: 确认框里写明已发布的成绩不受影响', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ status: 'published', publishedExamId: 'exam-1' }))
    const requests = teacherAnswers(true)
    await run('eaa_grading_delete_task', { task_id: 'grading-1' })
    expect(requests[0]?.detail).toContain('已发布的成绩不受影响')
  })
})

describe('eaa_grading_export — 导出到会话产出文件', () => {
  const workspace = (sessionId: string) => path.join(dataDir, 'workspaces', sessionId)

  it('成绩汇总 CSV: 写进这次对话的产出目录,内容就是页面导出用的那一份', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ status: 'review' }))
    await run('eaa_grading_export', { task_id: 'grading-1', format: 'csv', roster_names: ['张三'] }, { sessionId: 'sess-a' })
    expect(mocks.buildSummaryCsv).toHaveBeenCalledWith(expect.objectContaining({ id: 'grading-1' }), { rosterNames: ['张三'] })
    const file = path.join(workspace('sess-a'), '周测-成绩汇总.csv')
    expect(await fsp.readFile(file, 'utf8')).toBe('name,total\n张三,90\n')
  })

  it('日常作业导出的是「作业汇总」', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ kind: 'homework' }))
    await run('eaa_grading_export', { task_id: 'grading-1', format: 'csv' }, { sessionId: 'sess-b' })
    expect(await fsp.readFile(path.join(workspace('sess-b'), '周测-作业汇总.csv'), 'utf8')).toBe(
      'name,total\n张三,90\n',
    )
  })

  it('批阅痕迹 PDF: 页面导出用的渲染结果写进产出目录', async () => {
    await run('eaa_grading_export', { task_id: 'grading-1', format: 'pdf' }, { sessionId: 'sess-c' })
    expect(mocks.renderAnnotatedPdf).toHaveBeenCalledWith('grading-1', expect.objectContaining({ mode: 'paper' }))
    const bytes = await fsp.readFile(path.join(workspace('sess-c'), '周测-批阅痕迹.pdf'))
    expect(bytes.toString('latin1')).toBe('%PDF-1.4 fake')
  })

  it('回执里写明文件在对话页的「会话产出文件」里', async () => {
    const result = await run('eaa_grading_export', { task_id: 'grading-1', format: 'csv' }, { sessionId: 'sess-d' })
    const text = JSON.stringify(result.content)
    expect(text).toContain('周测-成绩汇总.csv')
    expect(text).toContain('会话产出文件')
  })

  it('任务名里的非法字符不会带进文件名', async () => {
    mocks.getTask.mockResolvedValue(makeTask({ name: '周测:1/2?' }))
    await run('eaa_grading_export', { task_id: 'grading-1', format: 'csv' }, { sessionId: 'sess-e' })
    const names = await fsp.readdir(workspace('sess-e'))
    expect(names).toEqual(['周测_1_2_-成绩汇总.csv'])
  })

  it('不在对话里(没有会话号): 没有产出目录,报错并说明去页面上导出', async () => {
    await expect(run('eaa_grading_export', { task_id: 'grading-1', format: 'csv' })).rejects.toThrow('会话产出')
    expect(mocks.buildSummaryCsv).not.toHaveBeenCalled()
  })
})
