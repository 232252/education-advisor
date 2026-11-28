// =============================================================
// grading/paper-store — 试卷级字段写入(身份/快照/复核)
//
// 从 grading-service.ts 抽出(batch168)。这三块都是「校验 + 改某份试卷的字段 +
// 落盘」,与任务状态机/发布/导入无关,却和它们挤在同一个 800 行类里:
//   - saveReview:教师复核落库,校验最密(batch103 评语类型、batch132 元素级
//     守卫、未知题目/分数越界/评分点下标越界);
//   - applyPaperSnapshot:回滚单份试卷到快照(批改重试链路);
//   - savePaperIdentity:卷面身份识别留痕(读到什么记什么,不改 status)。
// 这些校验此前没有直接测试(整段埋在 service 里,验证得起整套文件存储)。
// 抽出后依赖注入 getTask/saveTask/withTaskLock,可纯内存测试。
//
// 行为零变化:校验顺序、错误文案、锁粒度与历史 batch 注释全部沿用。
// =============================================================

import type { GradingPaper, GradingTask, PaperIdentityRecord, TeacherReview } from '@shared/types'

export interface PaperStoreDeps {
  getTask(taskId: string): Promise<GradingTask>
  saveTask(taskId: string, task: GradingTask): Promise<void>
  withTaskLock<T>(taskId: string, fn: () => Promise<T>): Promise<T>
}

/** 试卷状态白名单(快照回滚只允许回到这些中间态) */
const PAPER_STATUSES: ReadonlyArray<GradingPaper['status']> = [
  'unassigned',
  'pending',
  'graded',
  'failed',
]

export interface PaperSnapshotInput {
  ai?: GradingPaper['ai']
  aiSecondary?: GradingPaper['aiSecondary']
  disputedQuestions?: GradingPaper['disputedQuestions']
  review?: GradingPaper['review']
  error?: string
  status: GradingPaper['status']
}

export function createPaperStore(deps: PaperStoreDeps) {
  function findPaper(task: GradingTask, paperId: string): GradingPaper {
    const paper = task.papers.find((p) => p.id === paperId)
    if (!paper) throw new Error(`试卷不存在: ${paperId}`)
    return paper
  }

  return {
    /** 回滚单份试卷到给定快照(批改重试链路用;仅 grading/review 任务可回滚) */
    async applySnapshot(
      taskId: string,
      paperId: string,
      snap: PaperSnapshotInput,
    ): Promise<GradingTask> {
      if (!PAPER_STATUSES.includes(snap.status)) {
        throw new Error(`非法试卷状态: ${String(snap.status)}`)
      }
      return deps.withTaskLock(taskId, async () => {
        const task = await deps.getTask(taskId)
        if (task.status !== 'grading' && task.status !== 'review') {
          throw new Error(`任务状态 ${task.status} 不可回滚试卷`)
        }
        const paper = findPaper(task, paperId)
        paper.ai = snap.ai
        paper.aiSecondary = snap.aiSecondary
        paper.disputedQuestions = snap.disputedQuestions
        paper.review = snap.review
        paper.error = snap.error
        paper.status = snap.status
        task.updatedAt = new Date().toISOString()
        await deps.saveTask(taskId, task)
        return task
      })
    },

    /**
     * 卷面身份识别留痕:读到什么记什么(归组成功与否都写),
     * 供复核台/试卷表回显与排查;不影响 status/studentName。
     */
    async saveIdentity(
      taskId: string,
      paperId: string,
      identity: PaperIdentityRecord,
    ): Promise<GradingTask> {
      if (!identity || typeof identity !== 'object') throw new Error('identity 必须是对象')
      for (const key of ['name', 'number'] as const) {
        if (typeof identity[key] !== 'string') throw new Error(`identity.${key} 必须是字符串`)
      }
      if (
        !Array.isArray(identity.candidates) ||
        identity.candidates.some((c) => typeof c !== 'string')
      ) {
        throw new Error('identity.candidates 必须是字符串数组')
      }
      return deps.withTaskLock(taskId, async () => {
        const task = await deps.getTask(taskId)
        const paper = findPaper(task, paperId)
        paper.identity = {
          name: identity.name,
          number: identity.number,
          candidates: identity.candidates,
          ...(identity.matched ? { matched: identity.matched } : {}),
          readAt: identity.readAt || new Date().toISOString(),
        }
        task.updatedAt = new Date().toISOString()
        await deps.saveTask(taskId, task)
        return task
      })
    },

    /** 教师复核落库(分数越界拒收,口径同 AI 结果) */
    async saveReview(taskId: string, paperId: string, review: TeacherReview): Promise<GradingTask> {
      return deps.withTaskLock(taskId, async () => {
        const task = await deps.getTask(taskId)
        const paper = findPaper(task, paperId)
        if (!paper.ai) throw new Error('该试卷尚无 AI 结果,无需复核')
        if (task.status !== 'review' && task.status !== 'published') {
          throw new Error(`任务状态 ${task.status} 不可保存复核`)
        }
        // batch103: 评语必须是字符串 — 原只校验 score/marks,overallComment:42
        // 或 comment:{} 照存,summary-export/打印 .trim() 崩、复核台崩。
        if (review.overallComment !== undefined && typeof review.overallComment !== 'string') {
          throw new Error('复核总评语 overallComment 必须是字符串')
        }
        const fullMarkById = new Map(task.rubric.map((q) => [q.id, q.fullMark]))
        for (const [questionId, override] of Object.entries(review.questions ?? {})) {
          // batch132: 元素级守卫 — IPC 只校验容器 isRecord,questions:{q1:null}
          // 时 override.comment 对 null 取属性 TypeError,教师看到裸异常。
          if (!override || typeof override !== 'object' || Array.isArray(override)) {
            throw new Error(`复核逐题必须是对象: ${questionId}`)
          }
          if (override.comment !== undefined && typeof override.comment !== 'string') {
            throw new Error(`复核逐题评语 comment 必须是字符串: ${questionId}`)
          }
          const qdef = task.rubric.find((q) => q.id === questionId)
          const full = qdef ? fullMarkById.get(questionId) : undefined
          if (full === undefined || !qdef) throw new Error(`复核含未知题目: ${questionId}`)
          if (
            override.score !== undefined &&
            (!Number.isFinite(override.score) || override.score < 0 || override.score > full)
          ) {
            throw new Error(`复核分数越界 [0, ${full}]: ${questionId} = ${override.score}`)
          }
          if (override.marks !== undefined) {
            if (!Array.isArray(override.marks)) {
              throw new Error(`复核 marks 必须是数组: ${questionId}`)
            }
            const n = qdef.presetMarks?.length ?? 0
            for (const idx of override.marks) {
              if (!Number.isInteger(idx) || idx < 0 || idx >= n) {
                throw new Error(`复核评分点下标越界: ${questionId} = ${idx}`)
              }
            }
          }
        }
        paper.review = { ...review, reviewedAt: new Date().toISOString() }
        task.updatedAt = paper.review.reviewedAt
        await deps.saveTask(taskId, task)
        return task
      })
    },
  }
}

export type PaperStore = ReturnType<typeof createPaperStore>
