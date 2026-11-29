// =============================================================
// 学业目录(考试列表 / 配置)的取数 — 学业页、Dashboard 成绩视图、班级成绩分析共用
//
// batch255:三处各写了一份一模一样的 unwrapExams / unwrapConfig,且都经旧 unwrapApiData
// 把失败信封落成空数组 / null —— 失败和「没有考试」长得一样。收成一份,失败就 throw,
// 交 useMultiLoader 记进 errors。
// =============================================================

import type { AcademicConfig, ExamDef } from '@shared/types'
import { getAPI } from './ipc-client'
import { unwrapOrThrow } from './ipc-envelope'

/** 考试列表;主进程回失败信封时 throw */
export async function fetchExamCatalog(): Promise<ExamDef[]> {
  return unwrapOrThrow(await getAPI().academic.listExams(), [], 'exams')
}

/** 学业配置(科目 / 满分);主进程回失败信封时 throw */
export async function fetchAcademicConfig(): Promise<AcademicConfig | null> {
  return unwrapOrThrow(await getAPI().academic.getConfig(), null, 'config')
}
