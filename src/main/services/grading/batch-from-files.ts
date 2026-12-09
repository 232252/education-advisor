// =============================================================
// Grading from files — 对话一条龙的参数面与薄包装
//
// 编排本体在 grading/autopilot(ADR 0021): 批改页的「完全交给 AI」与这里的对话工具
// 共用同一条。本文件只留两件事:
//   - GradingFromFilesInput / GradingFromFilesResult: 对话工具 eaa_grading_from_files 的入参与回执;
//   - startGradingFromFiles: 把编排的结果转成对话工具习惯的形态 —— 建好任务之后失败也抛错,
//     但消息里带任务号与原因, 对话里的模型拿得到任务号去引导教师。
// =============================================================

import type { GradingStrategy, GradingStrictness, GradingTaskKind } from '@shared/types'
import { runGradingAutopilot } from './autopilot'

export { loadRoster } from './autopilot'

export interface GradingFromFilesInput {
  name: string
  semester?: string
  className?: string
  examDate?: string
  /** 批改口径(给分松紧);缺省 normal */
  gradingMode?: GradingStrictness
  /**
   * 流程策略。缺省: 考试卷 standard / 日常作业 fast —— 都写进任务字段,
   * 页面上显示的档位与实际开批的一致。extreme 须先经教师点击确认；
   * dual 未配置第二模型时直接失败。
   */
  gradingStrategy?: GradingStrategy
  /**
   * 任务类型。没有原卷时必须是日常作业(homework)—— 编排不替调用方猜。
   */
  kind?: GradingTaskKind
  /** 日常作业的作业要求(一两句);考试卷忽略 */
  homeworkBrief?: string
  /** 原卷/答案扫描(图片或 PDF)。考试卷必须有; 日常作业可以不给 */
  samplePaths?: string[]
  /** 学生作业(图片 / PDF / zip / 文件夹) */
  homeworkPaths: string[]
  /** 花名册文件(xlsx/xls/csv/md/txt/yaml;缺省只用 eaa 学生名单,两者合并去重) */
  rosterPaths?: string[]
  autoPublish?: boolean
}

export interface GradingFromFilesResult {
  taskId: string
  name: string
  semester: string
  kind: GradingTaskKind
  rubricQuestions: number
  papers: number
  assigned: number
  unresolved: number
  /** 单学生多页: 续页并入该生名下卷的份数 */
  merged: number
  /** 唯一命中但该生名下卷已批改(补录)的学生名 */
  duplicates: string[]
  gradingStarted: boolean
  autoPublish: boolean
  /** 本次写入任务的流程策略 */
  gradingStrategy: GradingStrategy
  hint: string
}

/**
 * 对话工具入口: 输入有问题、或建好任务之后哪一步失败, 都抛错(消息带任务号与原因);
 * 批改是异步作业,本函数在启动后立即返回。
 */
export async function startGradingFromFiles(
  input: GradingFromFilesInput,
  signal?: AbortSignal,
): Promise<GradingFromFilesResult> {
  const result = await runGradingAutopilot(input, signal)
  if (!result.ok) throw new Error(result.hint)
  return result
}
