// =============================================================
// Grading Publish — 批改结果发布为学业成绩(ExamDef + GradeRecord)
// 映射口径:
//   一个批改任务 → 一场考试(ExamDef, type='other', scope='ai-grading')
//   量规题目 → 科目(subjectId = "1.选择题" 顺序前缀保证唯一且可读)
//   另加"总分"科目(fullMark = 量规满分)
//   生效分 = 教师覆盖 > AI 分(grading-helpers 同一口径)
// 发布幂等: examId 复用 task.publishedExamId,batchSetGrades 按
// (examId, subjectId) upsert,重复发布=覆盖。
// =============================================================

import { todayIsoDate } from '@shared/academic-time'
import { TOTAL_SUBJECT_ID } from '@shared/academic-totals'
import {
  effectiveQuestionScore,
  effectiveTotalScoreForRubric,
  rubricFullMark,
} from '@shared/grading-helpers'
import type { ExamDef, GradeRecord, GradingTask } from '@shared/types'

// batch83: 常量单一来源收口到 @shared/academic-totals(渲染端求和/筛选同口径)
export { TOTAL_SUBJECT_ID }

export interface PublishPayload {
  examInput: Omit<ExamDef, 'id' | 'createdAt'>
  /** examId 在服务层确定(首次发布创建考试后回填 task.publishedExamId) */
  records: Array<Omit<GradeRecord, 'updatedAt' | 'examId'>>
  /** 无法发布的学生及原因(批改失败未复核/未归组等) */
  skipped: Array<{ paperId: string; studentName: string | null; reason: string }>
}

/** 题目 → 科目 id: 顺序前缀保证唯一,"1.选择题" 形式可直接显示 */
export function questionSubjectIds(rubric: GradingTask['rubric']): string[] {
  const used = new Set<string>([TOTAL_SUBJECT_ID])
  // batch137: 元素守卫 — 历史任务量规含 null 元素时 q.title TypeError,
  // getTask 只归一 papers 不归一 rubric(batch122/131 同族漏网)。
  return rubric
    .filter((q) => q && typeof q === 'object')
    .map((q, i) => {
      let candidate = `${i + 1}.${q.title}`
      while (used.has(candidate)) candidate = `${candidate}′`
      used.add(candidate)
      return candidate
    })
}

/**
 * 构造发布载荷(纯函数):
 * - 只发布"有归属学生且整卷生效分完整(按量规口径,AI 缺题须教师覆盖补齐)"的
 *   试卷 — 缺题卷整卷进 skipped,不发"总分=部分和、逐题缺一科"的记录
 * - 总分记录与逐题记录同批写入;note 标注 AI 批改溯源
 */
export function buildPublishPayload(task: GradingTask, noteOverride?: string): PublishPayload {
  // batch137: 量规元素归一 — null/非对象元素过滤,保证 subjectIds 与逐题
  // 循环索引对齐(原 questionSubjectIds 过滤后循环仍按原 rubric 索引会错位)。
  const rubric = (Array.isArray(task.rubric) ? task.rubric : []).filter(
    (q) => q && typeof q === 'object',
  )
  const subjectIds = questionSubjectIds(rubric)
  // batch122: 收口 rubricFullMark( finite 守卫) — 历史任务 fullMark=null/NaN
  // 原裸加落盘 NaN→序列化 null,学业页满分损坏且与 CSV 汇总口径背离。
  const fullMarkTotal = rubricFullMark(rubric)
  // batch105: 重发布沿用首次发布锚定的 note — 任务改名后新 note 与旧记录
  // 失配,对账清理不到旧生成绩(幽灵成绩)。锚定值由服务层传入。
  const note = noteOverride ?? `AI批改·${task.name}`
  // batch118: createdAt 是 toISOString()(UTC),东八区凌晨 slice(0,10) 取到
  // 昨天 — 日期一律本地时区(academic-time 契约),解析后按本地日历取日。
  const created = new Date(task.createdAt)
  const date =
    task.examDate ||
    (Number.isNaN(created.getTime()) ? task.createdAt.slice(0, 10) : todayIsoDate(created))

  const examInput: Omit<ExamDef, 'id' | 'createdAt'> = {
    name: task.name,
    type: 'other',
    date,
    semester: task.semester,
    scope: 'ai-grading',
    // 带上任务班级:学业页按生过滤"非本班考试"(任务未选班则留空=全员可见)
    classId: task.classId,
    className: task.className,
    subjects: [...subjectIds, TOTAL_SUBJECT_ID],
  }

  const records: PublishPayload['records'] = []
  const skipped: PublishPayload['skipped'] = []
  const publishedStudents = new Set<string>()
  for (const paper of task.papers) {
    // batch133: == null 兼判 undefined — 损坏卷缺 studentName 键时
    // undefined!==null 放行,产物经 grade-handlers typeof 校验整批抛错。
    if (paper.studentName == null) {
      skipped.push({ paperId: paper.id, studentName: null, reason: '未归组' })
      continue
    }
    if (!paper.ai) {
      skipped.push({ paperId: paper.id, studentName: paper.studentName, reason: '未批改' })
      continue
    }
    if (publishedStudents.has(paper.studentName)) {
      skipped.push({
        paperId: paper.id,
        studentName: paper.studentName,
        reason: '同学生已有另一份试卷，跳过以免覆盖成绩',
      })
      continue
    }
    const total = effectiveTotalScoreForRubric(paper, rubric)
    if (total === null) {
      skipped.push({ paperId: paper.id, studentName: paper.studentName, reason: '分数不完整' })
      continue
    }
    for (const [i, q] of rubric.entries()) {
      const score = effectiveQuestionScore(paper, q.id)
      if (score === null) {
        // 理论不可达(量规口径总分非 null 已保证逐题有分),防御性跳过
        skipped.push({ paperId: paper.id, studentName: paper.studentName, reason: '分数不完整' })
        continue
      }
      records.push({
        subjectId: subjectIds[i] as string,
        studentName: paper.studentName,
        score,
        // batch131: 逐题满分同总分侧 finite 守卫 — 历史任务 NaN/null 原样
        // 落盘序列化 null,渲染端 meanPct 按 fullMark>0 过滤该科静默退出均分。
        fullMark: Number.isFinite(q.fullMark) ? q.fullMark : 0,
        note,
      })
    }
    records.push({
      subjectId: TOTAL_SUBJECT_ID,
      studentName: paper.studentName,
      score: total,
      fullMark: fullMarkTotal,
      note,
    })
    publishedStudents.add(paper.studentName)
  }
  return { examInput, records, skipped }
}
