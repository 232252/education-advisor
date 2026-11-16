// =============================================================
// 总分科目判定 — 主进程发布与渲染端求和/筛选共用的单一来源。
// AI 批改发布(publish.ts)的考试带「总分」科目及记录;渲染端
// 逐科求和必须排除该科目,否则总分被双计(2×真实)。
// 'total' 为历史/兼容别名(概览页既有口径),一并识别。
// =============================================================

/** 总分科目 id(展示层直接回退显示该字符串) */
export const TOTAL_SUBJECT_ID = '总分'

/** 兼容别名:历史数据/外部导入可能用英文 id */
export const TOTAL_SUBJECT_ALIAS = 'total'

/** 判定科目 id 是否为「总分」类科目(求和时应排除,展示时保留) */
export function isTotalSubjectId(subjectId: string): boolean {
  return subjectId === TOTAL_SUBJECT_ID || subjectId === TOTAL_SUBJECT_ALIAS
}
