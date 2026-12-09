// =============================================================
// 日常作业汇总(纯函数,主进程与渲染层共用,无 IO)
//
// 日常作业不发布成绩,教师要的是三样: 谁没交、哪道题错得多、谁要订正哪几题。
// 这里把它们从任务数据里算出来,详情页的汇总卡、CSV 导出、讲评建议的提示词
// 都读同一份 —— 三处口径一致(生效分与发布/汇总同口径: 教师覆盖优先)。
//
// 口径:
//   - 已交 = 有归属学生且有扫描件(同一学生多份只算一个人;交了但批改失败也算已交);
//   - 未交 = 名单里没有作业的学生。名单由调用方给(渲染层有班级名单);名单为空时 rosterCount 为 0,
//     调用方要写「未统计」—— 没有名单不等于全班都交了;
//   - 按题 = 只数有 AI 结果的卷,同一学生多份只算首份读得出分数的;
//   - 订正清单 = 有没得满分题的学生及题号,全对的不出现;一份都没批时不该拿它说「全都做对了」;
//   - 容器守卫: 历史损坏 JSON(papers 非数组、量规含 null)不得抛。
// =============================================================

import { effectiveQuestionScore } from './grading-helpers'
import type { GradingTask } from './types'

/** 一道题的班级情况 */
export interface HomeworkQuestionStat {
  questionId: string
  title: string
  fullMark: number
  /** 读得出这道题分数的份数 */
  graded: number
  /** 没得满分的份数 */
  notFull: number
  /** 得 0 分的份数 */
  zero: number
}

/** 一个学生要订正的题 */
export interface HomeworkCorrection {
  studentName: string
  questions: Array<{ id: string; title: string }>
}

export interface HomeworkStats {
  /** 名单里的人数(去空白、去重);0 = 没有名单,未交无从统计 */
  rosterCount: number
  /** 已交的学生(按出现顺序) */
  submitted: string[]
  /** 名单里没有作业的学生(按名单顺序) */
  missing: string[]
  /** 认不出是谁的份数 */
  unassigned: number
  /** 批改失败的份数 */
  failed: number
  /** 已批改的份数(同一学生多份只算一份) */
  graded: number
  /** 按题情况(与量规同序) */
  questions: HomeworkQuestionStat[]
  /** 订正清单 */
  corrections: HomeworkCorrection[]
}

export function buildHomeworkStats(
  task: GradingTask,
  rosterNames: readonly string[] = [],
): HomeworkStats {
  const rubric = (Array.isArray(task?.rubric) ? task.rubric : []).filter(
    (q) => q && typeof q === 'object',
  )
  const papers = (Array.isArray(task?.papers) ? task.papers : []).filter(
    (p) => p && typeof p === 'object',
  )
  const stats = new Map<string, HomeworkQuestionStat>(
    rubric.map((q) => [
      q.id,
      {
        questionId: q.id,
        title: q.title,
        fullMark: Number.isFinite(q.fullMark) ? q.fullMark : 0,
        graded: 0,
        notFull: 0,
        zero: 0,
      },
    ]),
  )

  const submitted: string[] = []
  const submittedSet = new Set<string>()
  const counted = new Set<string>()
  const corrections: HomeworkCorrection[] = []
  let unassigned = 0
  let failed = 0
  let graded = 0

  for (const paper of papers) {
    // == null 兼判 undefined: 损坏卷缺 studentName 键时与发布/汇总同口径当作未归组
    if (paper.studentName == null) {
      unassigned++
      continue
    }
    if (!Array.isArray(paper.files) || paper.files.length === 0) continue
    if (!submittedSet.has(paper.studentName)) {
      submittedSet.add(paper.studentName)
      submitted.push(paper.studentName)
    }
    if (paper.status === 'failed') failed++
    if (!paper.ai || counted.has(paper.studentName)) continue

    const wrong: HomeworkCorrection['questions'] = []
    let scored = 0
    for (const q of rubric) {
      const score = effectiveQuestionScore(paper, q.id)
      if (score === null) continue
      const stat = stats.get(q.id)
      // 同 id 的题在量规里出现两次时 Map 只留一个,按顺序各记一次会重复计数
      if (!stat) continue
      scored++
      stat.graded++
      if (score < stat.fullMark) {
        stat.notFull++
        wrong.push({ id: q.id, title: q.title })
      }
      if (score === 0) stat.zero++
    }
    // 一道题的分数都读不出: 不算已批(与汇总导出「分数不完整跳过」同口径)
    if (scored === 0) continue
    counted.add(paper.studentName)
    graded++
    if (wrong.length > 0) corrections.push({ studentName: paper.studentName, questions: wrong })
  }

  const missing: string[] = []
  const roster = new Set<string>()
  for (const raw of Array.isArray(rosterNames) ? rosterNames : []) {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (name.length === 0 || roster.has(name)) continue
    roster.add(name)
    if (!submittedSet.has(name)) missing.push(name)
  }

  return {
    rosterCount: roster.size,
    submitted,
    missing,
    unassigned,
    failed,
    graded,
    questions: [...stats.values()],
    corrections,
  }
}
