// =============================================================
// grading/publish-task — 批改结果发布进学业管线
//
// 从 grading-service.ts 抽出(batch167)。这是数据写入最关键的一段:
//   首次发布创建考试 → 中间态立即落盘回填 examId → 幽灵成绩对账清理 →
//   批量 upsert 成绩 → 终态落盘。
// 历史上这里修过三次:
//   batch74 重发布 upsert 只覆盖不删 → 改派/删卷后旧生成绩永久残留;
//   batch84 对账清理按 note 过滤 → 原 some(note) 判定整考试全删,手工录入被连坐;
//   batch105 note 首次发布锚定 → 改名后重发布对账失配。
// 这些逻辑此前**没有任何测试**(整段埋在 1000 行 service 里,验证起整套存储)。
// 抽出后依赖注入 getTask/saveTask/withTaskLock,可用内存任务 + mock 学业服务
// 直接锁住对账与落盘顺序。
// =============================================================

import { isHomeworkTask } from '@shared/grading-helpers'
import type { GradingTask } from '@shared/types'
import { log } from '../../utils/logger'
import { academicService } from '../academic-service'
import { buildPublishPayload, type PublishPayload } from './publish'

export interface PublishTaskDeps {
  getTask(taskId: string): Promise<GradingTask>
  saveTask(taskId: string, task: GradingTask): Promise<void>
  withTaskLock<T>(taskId: string, fn: () => Promise<T>): Promise<T>
}

export type PublishTaskResult = {
  task: GradingTask
  published: number
  skipped: PublishPayload['skipped']
}

export function createPublishStore(deps: PublishTaskDeps) {
  return {
    /**
     * 发布批改结果进学业管线(review|published → published):
     * 首次发布创建考试并回填 publishedExamId;重复发布按
     * (examId, subjectId) 幂等 upsert。返回发布份数与跳过清单。
     */
    async publishTask(taskId: string): Promise<PublishTaskResult> {
      return deps.withTaskLock(taskId, async () => {
        const task = await deps.getTask(taskId)
        if (task.status !== 'review' && task.status !== 'published') {
          throw new Error(`任务状态 ${task.status} 不可发布(需先完成批改进入复核)`)
        }
        // 日常作业不发布成绩(不建考试、不写学业管线): 教师要的是作业汇总,页面上也没有发布按钮;
        // 对话工具与「批完自动发布」仍可能调到这里,所以在入口拦住
        if (isHomeworkTask(task)) {
          throw new Error('日常作业不发布成绩(只导出作业汇总)')
        }
        // batch105: 溯源 note 首次发布锚定 — published 态可改名,按当前
        // task.name 现算 note 会让改名后重发布对账失配,旧生成绩永久残留。
        const taskNote = task.publishedNote ?? `AI批改·${task.name}`
        const payload = buildPublishPayload(task, taskNote)
        if (payload.records.length === 0) {
          const reasons = payload.skipped.map((s) => s.reason).join('、')
          throw new Error(`没有可发布的成绩(${reasons})`)
        }
        // 首次发布创建考试;重复发布沿用同一考试(幂等 upsert)
        let examId = task.publishedExamId
        if (!examId) {
          const exam = await academicService.createExam(payload.examInput)
          examId = exam.id
          // 立即落盘回填的考试 id: 后续写成绩/终态写盘失败时,教师重试发布走
          // examId 复用分支,成绩按 (examId, subjectId) 幂等 upsert 覆盖残分,
          // 不再 createExam 生成同名新考试。中间态为「status 仍 review 但
          // publishedExamId 已有值」——复用分支只判 !examId,无冲突。
          task.publishedExamId = examId
          task.updatedAt = new Date().toISOString()
          await deps.saveTask(taskId, task)
        }
        // batch74: 重发布对账 — upsert 只覆盖不删除,改派/删卷后旧生成绩会
        // 永久残留(幽灵成绩污染学业页/排名/周报)。清理"本任务溯源(note)且
        // 不在本次载荷学生集"的旧记录。
        // batch84: 删除按 note 过滤 — 原 some(note) 判定却整考试全删,
        // 教师同考试手工录入(upsert 后无 note)被连带删除。
        const currentStudents = new Set(payload.records.map((r) => r.studentName))
        const existing = await academicService.getExamGrades(examId)
        for (const [studentName, grades] of Object.entries(existing)) {
          if (currentStudents.has(studentName)) continue
          if (grades.some((g) => g.note === taskNote)) {
            await academicService.removeGrades(studentName, examId, { note: taskNote })
          }
        }
        await academicService.batchSetGrades(payload.records.map((r) => ({ ...r, examId })))
        task.status = 'published'
        task.publishedExamId = examId
        task.publishedNote = taskNote
        task.publishedAt = new Date().toISOString()
        task.updatedAt = task.publishedAt
        await deps.saveTask(taskId, task)
        log(
          'info',
          'grading',
          `task published: ${taskId} → exam ${examId} (${payload.records.length} records, skipped ${payload.skipped.length})`,
        )
        return { task, published: payload.records.length, skipped: payload.skipped }
      })
    },
  }
}

export type PublishStore = ReturnType<typeof createPublishStore>
