// =============================================================
// EAA Tools — AI 批改管理(ADR 0023): 在对话里管理「批改作业」页里已有的任务
// 改任务信息 / 改量规 / 归组 / 合并多页 / 开批 / 重批 / 中止 / 导出到会话产出 / 删除任务。
// 建任务、改流程策略、发布成绩见 grading-write-tools.ts;读见 grading-tools.ts。
//
// 工具复用页面已经在用的服务函数,这里只整理入参与「什么时候必须教师点击」:
//   - 删除任务、已批过的日常作业改量规(结果作废): 每次都等教师点击(删除类,不能委托);
//   - 极致档位的开批 / 重批: 等费用确认;
//   - 其余不弹框。模型没有 confirm 参数可以代替这些点击。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import type { AgentTool } from '@main/services/llm-contracts'
import type { StudentCandidate } from '@shared/grading-helpers'
import { isHomeworkTask, normalizeGradingStrategy } from '@shared/grading-helpers'
import type { GradingTask, RubricQuestion } from '@shared/types'
import { Type } from 'typebox'
import { getCurrentHostCallContext } from '../../../ipc/handle'
import { ensureSessionWorkspace } from '../../dsh/session-workspace'
import { loadRoster } from '../../grading/autopilot'
import {
  abortGrading,
  isGradingActive,
  regradePapers,
  startGrading,
} from '../../grading/grading-pipeline'
import { gradingService } from '../../grading/grading-service'
import { mergeRosters } from '../../grading/roster-merge'
import { buildSummaryCsv } from '../../grading/summary-export'
import { validateRubric } from '../../grading/task-guards'
import { resolveAppDataDir } from '../../paths'
import { printService, safeFileName } from '../../print-service'
import { requireTeacherConfirm } from '../../teacher-confirm'
import { jsonResult } from './shared'

const taskIdParam = Type.String({
  description: '批改任务 ID(来自 eaa_grading_overview 或 eaa_grading_from_files 回执)。不要猜。',
})

const rubricQuestionSchema = Type.Object({
  id: Type.String({ description: '题目 ID,任务内唯一,如 q-1、q-2' }),
  title: Type.String({ description: '题号或题名' }),
  fullMark: Type.Number({ description: '满分(正数)' }),
  type: Type.Optional(
    Type.Union([Type.Literal('objective'), Type.Literal('subjective')], {
      description:
        '客观题(objective)只标对错与得分;主观题(subjective)加页边批注。不传按标题关键词推导。',
    }),
  ),
  referenceAnswer: Type.Optional(
    Type.String({ description: '参考答案 / 评分标准(AI 判分的依据)' }),
  ),
  order: Type.Optional(Type.Number({ description: '题目顺序(从 1 起);不填按给出的先后顺序排' })),
})

const updateTaskParams = Type.Object({
  task_id: taskIdParam,
  name: Type.Optional(Type.String({ description: '新的任务名' })),
  class_name: Type.Optional(
    Type.String({ description: '新的班级名(批改时按它过滤花名册、认卷面姓名)' }),
  ),
  exam_date: Type.Optional(Type.String({ description: '考试日期 YYYY-MM-DD' })),
  grading_mode: Type.Optional(
    Type.Union([Type.Literal('strict'), Type.Literal('normal'), Type.Literal('lenient')], {
      description:
        '给分松紧,不是流程策略: strict=严格 / normal=正常 / lenient=宽松。要改快改、双评、极致用 eaa_grading_set_strategy。',
    }),
  ),
  homework_brief: Type.Optional(
    Type.String({
      description:
        '日常作业的作业要求(一两句,如「课本第 12 页 1–5 题」)。只有日常作业任务有;考试卷不要传。',
    }),
  ),
})

const updateRubricParams = Type.Object({
  task_id: taskIdParam,
  rubric: Type.Array(rubricQuestionSchema, {
    description: '完整的一套量规(整套替换,不是只传要改的题)。',
  }),
})

const assignPaperParams = Type.Object({
  task_id: taskIdParam,
  paper_id: Type.String({ description: '要归组的卷的 ID(见 eaa_grading_overview 返回的 papers)' }),
  student_name: Type.Optional(
    Type.Union([Type.String(), Type.Null()], {
      description: '把这份卷归给哪个学生(姓名须与花名册一致)。null 表示取消归属,卷回到未归组。',
    }),
  ),
  on_duplicate: Type.Optional(
    Type.Union([Type.Literal('error'), Type.Literal('merge'), Type.Literal('separate')], {
      description:
        '这个学生名下已经有一份还没批的卷时怎么办: error=不动并报错(默认,拿不准先问教师);merge=当作同一份作业的续页并进那份卷;separate=确实是两份不同的卷,另立一份。',
    }),
  ),
})

const mergePapersParams = Type.Object({
  task_id: taskIdParam,
  anchor_id: Type.String({ description: '并进去的那份卷的 ID(通常是有姓名的首页)' }),
  source_id: Type.String({ description: '被并入的卷的 ID(续页);并入后这份卷不再单独存在' }),
})

const startParams = Type.Object({
  task_id: taskIdParam,
  roster: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.String(),
        aliases: Type.Optional(Type.Array(Type.String(), { description: '别名、曾用名、学号' })),
      }),
      { description: '用来认卷面姓名的学生名单;与任务班级的花名册合并去重' },
    ),
  ),
  auto_publish: Type.Optional(
    Type.Boolean({
      description:
        '批完是否写入学业成绩。默认 true;有认不出、批改失败、把握低或双评分歧的卷时照样停在待复核、不自动发布。日常作业不发布成绩。',
    }),
  ),
})

const regradeParams = Type.Object({
  task_id: taskIdParam,
  paper_ids: Type.Array(Type.String(), {
    description: '要重改的卷的 ID(1~200 个)。重改会覆盖这些卷上次的 AI 结果与教师复核。',
  }),
})

const taskOnlyParams = Type.Object({ task_id: taskIdParam })

const exportParams = Type.Object({
  task_id: taskIdParam,
  format: Type.Union([Type.Literal('csv'), Type.Literal('pdf')], {
    description:
      'csv=成绩汇总(日常作业是作业汇总,含未交名单);pdf=逐页带批阅痕迹的 PDF。文件写进这次对话的「会话产出文件」。',
  }),
  roster_names: Type.Optional(
    Type.Array(Type.String(), {
      description: '导出 csv 时的班级名单:日常作业的「未交」只能从名单算出来。',
    }),
  ),
  paper_ids: Type.Optional(
    Type.Array(Type.String(), { description: '导出 pdf 时只导这几份卷;不给就全部已批改的卷。' }),
  ),
})

async function requireTask(taskId: string): Promise<GradingTask> {
  if (typeof taskId !== 'string' || taskId.length === 0) {
    throw new Error('缺少批改任务 ID(task_id)')
  }
  return gradingService.getTask(taskId)
}

/** 编辑类操作的统一挡板: 批改进行中不动任务 */
function assertNotGrading(task: GradingTask, action: string): void {
  if (task.status === 'grading') {
    throw new Error(`AI 批改进行中,不能${action};等批完,或先中止(eaa_grading_abort)`)
  }
}

/** 极致档位的费用确认: 永远等教师点击,confirm 参数代替不了 */
async function confirmExtremeIfNeeded(task: GradingTask, action: string, signal?: AbortSignal) {
  if (normalizeGradingStrategy(task.gradingStrategy) !== 'extreme') return
  await requireTeacherConfirm(
    { kind: 'extreme-grading', detail: `${task.name}(${action})` },
    signal,
  )
}

/**
 * 模型给的量规整理成服务层认的形态: 没写 order 的按先后顺序补上(参数说明里它是可选的),
 * 再过一遍服务层的量规校验 —— 不合法就当场报错, 不等教师点了确认才被服务拒绝。
 */
function normalizeRubric(value: unknown): RubricQuestion[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('评分标准不能没有题目: rubric 至少给一道题')
  }
  const rubric = value.map((question, index) => {
    if (!question || typeof question !== 'object') return question as RubricQuestion
    const row = question as Record<string, unknown>
    return { ...row, order: typeof row.order === 'number' ? row.order : index + 1 }
  }) as RubricQuestion[]
  validateRubric(rubric)
  return rubric
}

function parseRoster(value: unknown): StudentCandidate[] {
  if (!Array.isArray(value)) return []
  const out: StudentCandidate[] = []
  for (const raw of value as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as { name?: unknown; aliases?: unknown }
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (!name) continue
    const aliases = Array.isArray(row.aliases)
      ? (row.aliases as unknown[]).filter(
          (alias): alias is string => typeof alias === 'string' && alias.trim().length > 0,
        )
      : undefined
    out.push({ name, aliases })
  }
  return out
}

/** 导出汇总时给的班级名单: 非数组当作没给;去空白、去重、限长 */
function parseRosterNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const name of value.slice(0, 2000)) {
    if (typeof name !== 'string') continue
    const trimmed = name.trim()
    if (trimmed.length === 0 || trimmed.length > 100 || out.includes(trimmed)) continue
    out.push(trimmed)
  }
  return out
}

function taskBrief(task: GradingTask) {
  return {
    task_id: task.id,
    name: task.name,
    status: task.status,
    kind: isHomeworkTask(task) ? 'homework' : 'exam',
    papers: task.papers.length,
  }
}

export const gradingUpdateTaskTool: AgentTool<typeof updateTaskParams> = {
  name: 'eaa_grading_update_task',
  label: '修改批改任务信息',
  description:
    '修改已有批改任务的信息:任务名、班级、考试日期、给分松紧(grading_mode),以及日常作业的作业要求(homework_brief)。' +
    '不改评分标准(用 eaa_grading_update_rubric)、不改流程策略(用 eaa_grading_set_strategy)。批改进行中不能改。没有 confirm 参数,也不需要教师点击。',
  parameters: updateTaskParams,
  execute: async (_toolCallId, params) => {
    const task = await requireTask(params.task_id)
    if (task.status === 'grading') {
      throw new Error(
        `「${task.name}」AI 批改进行中,任务不可编辑;等批完,或先中止(eaa_grading_abort)`,
      )
    }
    const patch: Parameters<typeof gradingService.updateTask>[1] = {}
    if (params.name !== undefined) patch.name = params.name
    if (params.class_name !== undefined) patch.className = params.class_name
    if (params.exam_date !== undefined) patch.examDate = params.exam_date
    if (params.grading_mode !== undefined) patch.gradingMode = params.grading_mode
    if (params.homework_brief !== undefined) {
      if (!isHomeworkTask(task)) {
        throw new Error(
          `「${task.name}」是考试卷,没有「作业要求」(只有日常作业才有);要改判分依据请用 eaa_grading_update_rubric 改量规`,
        )
      }
      patch.homeworkBrief = params.homework_brief
    }
    if (Object.keys(patch).length === 0) {
      throw new Error(
        '没有要修改的内容:至少给 name / class_name / exam_date / grading_mode / homework_brief 之一',
      )
    }
    const updated = await gradingService.updateTask(task.id, patch)
    return jsonResult(
      { ...taskBrief(updated), changed: Object.keys(patch) },
      `已更新批改任务「${updated.name}」`,
    )
  },
}

export const gradingUpdateRubricTool: AgentTool<typeof updateRubricParams> = {
  name: 'eaa_grading_update_rubric',
  label: '修改评分标准',
  description:
    '整套替换批改任务的量规(题目、满分、评分标准)。' +
    '考试卷:只有还没开始批改时能改,已有批改结果后量规锁定(要改请新建任务)。' +
    '日常作业:任何时候都能换标准;已经批过的,换标准会让已有的批改结果与复核作废、任务回到就绪——这时应用会弹出确认,教师点了才改。' +
    '没有 confirm 参数;改完之后要用 eaa_grading_start 重新开批。',
  parameters: updateRubricParams,
  execute: async (_toolCallId, params, signal) => {
    const task = await requireTask(params.task_id)
    assertNotGrading(task, '改量规')
    // 先把量规整理好、校验过, 再谈确认: 不合法的量规不该让教师白点一次
    const rubric = normalizeRubric(params.rubric)
    if (!isHomeworkTask(task)) {
      // 考试卷已有批改结果时由服务拒绝(量规锁定)
      const updated = await gradingService.updateTask(task.id, { rubric })
      return jsonResult(
        { ...taskBrief(updated), questions: updated.rubric.length },
        `已更新「${updated.name}」的量规(${updated.rubric.length} 题)`,
      )
    }
    const graded = task.papers.filter((paper) => paper.ai).length
    if (graded > 0) {
      await requireTeacherConfirm(
        {
          kind: 'grading-write',
          detail: `日常作业「${task.name}」改评分标准:已批的 ${graded} 份结果与复核作废,任务回到就绪,需要重新开批`,
        },
        signal,
      )
    }
    const updated = await gradingService.replaceHomeworkRubric(task.id, rubric)
    return jsonResult(
      {
        ...taskBrief(updated),
        questions: updated.rubric.length,
        results_discarded: graded,
        hint:
          graded > 0
            ? '已换评分标准,原有的批改结果作废;需要用 eaa_grading_start 重新开批。'
            : '已更新评分标准。',
      },
      graded > 0 ? '已换评分标准,原有批改结果作废' : `已更新「${updated.name}」的评分标准`,
    )
  },
}

export const gradingAssignPaperTool: AgentTool<typeof assignPaperParams> = {
  name: 'eaa_grading_assign_paper',
  label: '归组试卷',
  description:
    '把一份还没批改的卷归给某个学生(或传 null 取消归属、回到未归组)。' +
    '这个学生名下已经有一份还没批的卷时默认不动:是同一份作业的续页就传 on_duplicate="merge" 并进去,确实是两份不同的卷才传 "separate"。拿不准先问教师。' +
    '已经批改过的卷不能改归属。没有 confirm 参数,也不需要教师点击。',
  parameters: assignPaperParams,
  execute: async (_toolCallId, params) => {
    const task = await requireTask(params.task_id)
    assertNotGrading(task, '归组')
    const paper = task.papers.find((item) => item.id === params.paper_id)
    if (!paper) {
      throw new Error(
        `试卷不存在: ${params.paper_id}(卷的 ID 见 eaa_grading_overview 返回的 papers)`,
      )
    }
    if (paper.ai) {
      throw new Error(
        `这份卷(${paper.id})已经批改过,不能再改归属——分数是按原来的学生批的。要在页面的复核台处理。`,
      )
    }
    const wanted = typeof params.student_name === 'string' ? params.student_name.trim() : ''
    const studentName = wanted.length > 0 ? wanted : null
    if (studentName !== null) {
      const owner = task.papers.find(
        (item) => item.studentName === studentName && item.id !== paper.id && !item.ai,
      )
      if (owner && params.on_duplicate !== 'separate') {
        if (params.on_duplicate === 'merge') {
          await gradingService.appendPaperPages(task.id, owner.id, paper.id)
          return jsonResult(
            {
              task_id: task.id,
              paper_id: paper.id,
              merged_into: owner.id,
              student: studentName,
              hint: `已把这份卷的页面并入「${studentName}」名下已有的卷(${owner.id})。`,
            },
            `已并入「${studentName}」名下的卷`,
          )
        }
        throw new Error(
          `学生「${studentName}」名下已经有一份还没批的卷(${owner.id}),没有改动。` +
            '如果这份是同一份作业的续页,传 on_duplicate="merge" 并进去;确实是两份不同的卷,传 on_duplicate="separate" 另立。拿不准先问教师。',
        )
      }
    }
    const updated = await gradingService.assignPaper(task.id, paper.id, studentName)
    return jsonResult(
      {
        task_id: updated.id,
        paper_id: paper.id,
        student: studentName,
        unassigned: updated.papers.filter((item) => item.studentName === null).length,
        hint:
          studentName === null
            ? '已取消归属,这份卷回到未归组。'
            : `已把这份卷归给${studentName}。还有未归组的卷时可以继续归组,归完用 eaa_grading_start 开批。`,
      },
      studentName === null ? '已取消归属' : `已把卷归给${studentName}`,
    )
  },
}

export const gradingMergePapersTool: AgentTool<typeof mergePapersParams> = {
  name: 'eaa_grading_merge_papers',
  label: '合并多页试卷',
  description:
    '多页归组:把 source 卷的页面并入 anchor 卷(比如姓名只写在首页、后面几页被拆成了单独的卷)。并入后 source 卷不再单独存在。已经批改过的卷不能并入。没有 confirm 参数。',
  parameters: mergePapersParams,
  execute: async (_toolCallId, params) => {
    const task = await requireTask(params.task_id)
    assertNotGrading(task, '合并试卷')
    const updated = await gradingService.appendPaperPages(
      task.id,
      params.anchor_id,
      params.source_id,
    )
    const anchor = updated.papers.find((item) => item.id === params.anchor_id)
    return jsonResult(
      {
        task_id: updated.id,
        anchor_id: params.anchor_id,
        source_id: params.source_id,
        student: anchor?.studentName ?? null,
        hint: `已把卷 ${params.source_id} 的页面并入卷 ${params.anchor_id}。`,
      },
      '已合并试卷',
    )
  },
}

export const gradingStartTool: AgentTool<typeof startParams> = {
  name: 'eaa_grading_start',
  label: '开始批改',
  description:
    '对已有任务开批(异步,启动后立即返回;进度用 eaa_grading_overview 看,要停下来用 eaa_grading_abort)。' +
    '还没归组的卷会在作业里按学生名单(roster 与任务班级的花名册合并)认卷面姓名。' +
    '草稿任务里已经有卷时会先置为就绪。批完不一定自动发布:有认不出、批改失败、把握低或双评分歧的卷时停在待复核。' +
    '极致档位会弹出费用确认,教师点了才开批;没有 confirm 参数可以代替。',
  parameters: startParams,
  execute: async (_toolCallId, params, signal) => {
    const task = await requireTask(params.task_id)
    if (isGradingActive(task.id)) {
      throw new Error(`「${task.name}」正在批改中,不能重复开批;进度用 eaa_grading_overview 看`)
    }
    if (task.status === 'draft') {
      if (task.papers.length === 0) {
        throw new Error(
          `「${task.name}」还没有导入试卷,不能开批;先在「批改作业」页导入,或用 eaa_grading_from_files 新建`,
        )
      }
      await gradingService.setStatus(task.id, 'ready')
    } else if (task.status !== 'ready' && task.status !== 'review') {
      throw new Error(`「${task.name}」的状态是 ${task.status},不能开始批改(需要是就绪或待复核)`)
    }
    await confirmExtremeIfNeeded(task, `开批 ${task.papers.length} 份`, signal)
    const roster = mergeRosters(parseRoster(params.roster), await loadRoster(task.className))
    const autoPublish = params.auto_publish !== false
    await startGrading(task.id, null, roster, { autoPublish })
    const unassigned = task.papers.filter((paper) => paper.studentName === null).length
    const homework = isHomeworkTask(task)
    return jsonResult(
      {
        task_id: task.id,
        status: 'grading',
        papers: task.papers.length,
        unassigned,
        auto_publish: homework ? false : autoPublish,
        hint: homework
          ? '日常作业已开始 AI 批改(异步),不发布成绩;批完出作业汇总与讲评建议。'
          : '已开始 AI 批改(异步)。批完有需要教师看的卷时会停在待复核并通知;其余自动发布成绩。',
      },
      `「${task.name}」已开始批改`,
    )
  },
}

export const gradingRegradeTool: AgentTool<typeof regradeParams> = {
  name: 'eaa_grading_regrade',
  label: '重改试卷',
  description:
    '对指定的卷重新跑一次 AI 批改(异步,启动后立即返回),会覆盖这些卷上次的 AI 结果与教师复核。' +
    '已发布的任务重改后需要重新发布(eaa_grading_publish)才更新学业里的成绩。' +
    '极致档位会弹出费用确认,教师点了才重改;没有 confirm 参数可以代替。',
  parameters: regradeParams,
  execute: async (_toolCallId, params, signal) => {
    const ids = [...new Set(params.paper_ids)].filter(
      (id) => typeof id === 'string' && id.length > 0,
    )
    if (ids.length === 0 || ids.length > 200) {
      throw new Error('要重改的卷(paper_ids)需是 1~200 个非空的卷 ID')
    }
    const task = await requireTask(params.task_id)
    assertNotGrading(task, '重改')
    await confirmExtremeIfNeeded(task, `重改 ${ids.length} 份`, signal)
    await regradePapers(task.id, ids, null)
    return jsonResult(
      {
        task_id: task.id,
        regraded: ids.length,
        status: 'grading',
        hint: `已开始重改 ${ids.length} 份(异步),上次的 AI 结果与复核会被覆盖;已发布的任务重改后需要重新发布(eaa_grading_publish)。`,
      },
      `「${task.name}」已开始重改 ${ids.length} 份`,
    )
  },
}

export const gradingAbortTool: AgentTool<typeof taskOnlyParams> = {
  name: 'eaa_grading_abort',
  label: '中止批改',
  description:
    '中止这个任务正在跑的 AI 批改。已经批完的结果保留,之后可以用 eaa_grading_start 续批。',
  parameters: taskOnlyParams,
  execute: async (_toolCallId, params) => {
    const task = await requireTask(params.task_id)
    const aborted = abortGrading(task.id)
    return jsonResult(
      {
        task_id: task.id,
        aborted,
        hint: aborted
          ? `已中止「${task.name}」的批改;已批完的结果保留,可以续批(eaa_grading_start)。`
          : `「${task.name}」现在没有在跑的批改。`,
      },
      aborted ? `已中止「${task.name}」的批改` : `「${task.name}」没有在跑的批改`,
    )
  },
}

export const gradingDeleteTaskTool: AgentTool<typeof taskOnlyParams> = {
  name: 'eaa_grading_delete_task',
  label: '删除批改任务',
  description:
    '删除一个批改任务连同它的试卷文件、AI 结果与复核,不能撤销。应用会弹出确认框,教师点了才删。' +
    '已经发布到学业的成绩不受影响。批改进行中要先中止(eaa_grading_abort)。没有 confirm 参数,不要自填。',
  parameters: taskOnlyParams,
  execute: async (_toolCallId, params, signal) => {
    const task = await requireTask(params.task_id)
    if (isGradingActive(task.id)) {
      throw new Error(
        `「${task.name}」正在批改中,不能删除;先中止(eaa_grading_abort),等它停下来再删`,
      )
    }
    const published =
      task.publishedExamId !== undefined ? `;已发布的成绩不受影响,仍留在学业里。` : ''
    await requireTeacherConfirm(
      {
        kind: 'grading-write',
        detail: `删除批改任务「${task.name}」(${task.papers.length} 份卷${published})`,
      },
      signal,
    )
    await gradingService.deleteTask(task.id)
    return jsonResult(
      { task_id: task.id, deleted: true, hint: `已删除批改任务「${task.name}」。` },
      `已删除批改任务「${task.name}」`,
    )
  },
}

export const gradingExportTool: AgentTool<typeof exportParams> = {
  name: 'eaa_grading_export',
  label: '导出汇总与批阅痕迹',
  description:
    '把批改任务导出成文件,写进这次对话的「会话产出文件」(对话页下方可以打开、另存):' +
    'format=csv 是成绩汇总(日常作业是作业汇总,给 roster_names 才能算未交名单);format=pdf 是逐页带批阅痕迹的 PDF。' +
    '不在对话里的运行没有产出目录,这个工具会失败——那种情况请到「批改作业」页导出。套打与家长报告不在本工具里。',
  parameters: exportParams,
  execute: async (_toolCallId, params) => {
    const task = await requireTask(params.task_id)
    const sessionId = getCurrentHostCallContext()?.sessionId
    const dir = sessionId ? await ensureSessionWorkspace(resolveAppDataDir(), sessionId) : null
    if (!dir) {
      throw new Error(
        '导出要写进这次对话的产出文件,但当前运行不在对话里、没有会话产出目录;请到「批改作业」页导出',
      )
    }
    if (params.format === 'csv') {
      const label = isHomeworkTask(task) ? '作业汇总' : '成绩汇总'
      const csv = buildSummaryCsv(task, { rosterNames: parseRosterNames(params.roster_names) })
      const file = safeFileName(`${task.name}-${label}`, label, '.csv')
      await fsp.writeFile(path.join(dir, file), csv, { encoding: 'utf8', mode: 0o600 })
      return jsonResult(
        {
          task_id: task.id,
          format: 'csv',
          file,
          hint: `已导出到这次对话的产出文件:${file}。教师可以在对话页的「会话产出文件」里打开或另存。`,
        },
        `已导出「${task.name}」的${label}`,
      )
    }
    const pdf = await printService.renderAnnotatedPdf(task.id, {
      mode: 'paper',
      ...(params.paper_ids && params.paper_ids.length > 0 ? { paperIds: params.paper_ids } : {}),
    })
    const file = safeFileName(`${task.name}-批阅痕迹`, '批阅痕迹', '.pdf')
    await fsp.writeFile(path.join(dir, file), Buffer.from(pdf), { mode: 0o600 })
    return jsonResult(
      {
        task_id: task.id,
        format: 'pdf',
        file,
        hint: `已导出到这次对话的产出文件:${file}。教师可以在对话页的「会话产出文件」里打开或另存。`,
      },
      `已导出「${task.name}」的批阅痕迹`,
    )
  },
}

/** 能力域 grading_write 的全部工具(只授予 main,见 eaa/tools/registry.ts) */
export const gradingManageTools = [
  gradingUpdateTaskTool,
  gradingUpdateRubricTool,
  gradingAssignPaperTool,
  gradingMergePapersTool,
  gradingStartTool,
  gradingRegradeTool,
  gradingAbortTool,
  gradingExportTool,
  gradingDeleteTaskTool,
] as const
