// =============================================================
// load-source-labels — 「N 项数据加载失败」条里列的名字
//
// useMultiLoader 的 key 是各 hook 给 fetcher 起的标识符(stats / exams / classGrades…),
// batch255 的失败条照原样列出来,教师看不懂。这里查表给名字;查不到原样返回 key ——
// 新增一份数据时忘了配文案,条不会红、也不会空,只是显示标识符
// (tests/renderer/lib/load-source-labels.test.ts 会把漏配的照出来)。
// =============================================================

import { t } from '../i18n'

/** fetcher 名 → 文案键。同名 key 在多个 hook 里是同一份数据(exams / config / classGrades)。 */
const SOURCE_LABEL_KEYS: Record<string, string> = {
  // 首页默认视图(useDashboardData)
  stats: 'loadSource.stats',
  summary: 'loadSource.summary',
  ranking: 'loadSource.ranking',
  eaaInfo: 'loadSource.eaaInfo',
  tagData: 'loadSource.tagData',
  allStudents: 'loadSource.allStudents',
  allEvents: 'loadSource.allEvents',
  // 名单与学业目录(学业页、成绩视图、班级成绩分析共用)
  students: 'loadSource.students',
  classList: 'loadSource.classList',
  exams: 'loadSource.exams',
  config: 'loadSource.config',
  // 成绩
  classGrades: 'loadSource.classGrades',
  gradesA: 'loadSource.gradesA',
  gradesB: 'loadSource.gradesB',
  gradesByExam: 'loadSource.gradesByExam',
}

export function loadSourceLabel(key: string): string {
  const labelKey = SOURCE_LABEL_KEYS[key]
  return labelKey ? t(labelKey) : key
}

/** 表里登记的全部 fetcher 名(给用例对账用) */
export const LOAD_SOURCE_KEYS: readonly string[] = Object.freeze(Object.keys(SOURCE_LABEL_KEYS))
