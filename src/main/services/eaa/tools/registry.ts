// =============================================================
// EAA Tools — 工具注册与 capability 映射(allEAATools / getToolsByCapability)
// 从 eaa-tools.ts 拆分(纯重构,逻辑逐字搬移)
// =============================================================

import type { AgentTool } from '@main/services/llm-contracts'
import { appManageTools, appReadTools } from '../../agent/app-tools'
import { examGradesTool, examsTool, studentGradesTool } from './academic-tools'
import { deleteExamTool, setGradeTool } from './academic-write-tools'
import {
  archiveClassTool,
  createClassTool,
  importStudentsTool,
  listClassesTool,
  restoreClassTool,
  updateClassTool,
} from './class-tools'
import { addEventTool, revertEventTool } from './event-tools'
import { importGradesTool } from './grade-import-tools'
import { gradingManageTools } from './grading-manage-tools'
import { gradingOverviewTool, gradingStudentTool } from './grading-tools'
import {
  gradingFromFilesTool,
  gradingPublishTool,
  gradingSetStrategyTool,
} from './grading-write-tools'
import { labDecideApplicationTool, labListApplicationsTool } from './lab-application-tools'
import {
  labCheckExperimentTool,
  labFillGapsTool,
  labGetUnitTool,
  labImportSourceTool,
  labListRoomsTool,
  labSearchItemsTool,
  labUpsertItemTool,
} from './lab-tools'
import { historyTool, queryScoreTool, searchEventsTool, tagTool } from './query-tools'
import {
  codesTool,
  listStudentsTool,
  rangeTool,
  rankingTool,
  statsTool,
  summaryTool,
} from './report-tools'
import { addStudentTool, deleteStudentTool, setStudentMetaTool } from './student-tools'

// =============================================================
// 导出：按能力分组的工具集
// =============================================================

/**
 * 安全工具集：不含删除操作，用于 'all'/'*' capability 和大多数 Agent。
 * deleteStudentTool 是危险操作，必须显式声明 'delete' capability 才能获得。
 */
export const allEAATools: AnyAgentTool[] = [
  queryScoreTool,
  addEventTool,
  historyTool,
  searchEventsTool,
  listStudentsTool,
  rankingTool,
  statsTool,
  codesTool,
  summaryTool,
  addStudentTool,
  rangeTool,
  setStudentMetaTool,
  revertEventTool,
  tagTool,
  listClassesTool,
  createClassTool,
  updateClassTool,
  archiveClassTool,
  restoreClassTool,
  importStudentsTool,
  // 学业考试数据(academic-service 直读,不走 Rust CLI)
  examsTool,
  examGradesTool,
  studentGradesTool,
  importGradesTool,
  setGradeTool,
  deleteExamTool,
  // AI 批改数据(grading-service 直读,只读)
  gradingOverviewTool,
  gradingStudentTool,
  gradingFromFilesTool,
  gradingSetStrategyTool,
  gradingPublishTool,
]

/** 危险工具集：仅在 Agent 显式声明 'delete' capability 时才暴露 */
export const dangerousEAATools: AnyAgentTool[] = [deleteStudentTool]

// biome-ignore lint/suspicious/noExplicitAny: 异构工具集合，TSchema 约束不兼容 unknown
type AnyAgentTool = AgentTool<any>

/** 按 capability 名称匹配工具 */
export function getToolsByCapability(capabilities: string[]): AnyAgentTool[] {
  const capSet = new Set(capabilities.map((c) => c.toLowerCase()))

  const tools = new Set<AnyAgentTool>()

  // 'all' / '*' 授予安全工具全集(不含删除)
  if (capSet.has('all') || capSet.has('*')) {
    for (const t of allEAATools) tools.add(t)
  }

  // 'delete' 是独立危险 capability,即使配了 'all' 也必须显式声明才获得删除工具
  if (capSet.has('delete')) {
    for (const t of dangerousEAATools) tools.add(t)
  }

  const mapping: Record<string, AnyAgentTool[]> = {
    score: [queryScoreTool],
    add_event: [addEventTool],
    history: [historyTool],
    search: [searchEventsTool],
    list: [listStudentsTool, listClassesTool],
    ranking: [rankingTool],
    stats: [statsTool],
    codes: [codesTool],
    summary: [summaryTool],
    add_student: [addStudentTool, importStudentsTool],
    range: [rangeTool],
    set_student_meta: [setStudentMetaTool],
    revert: [revertEventTool],
    tag: [tagTool],
    delete: [deleteStudentTool],
    read: [
      queryScoreTool,
      historyTool,
      searchEventsTool,
      listStudentsTool,
      listClassesTool,
      rankingTool,
      statsTool,
      codesTool,
      summaryTool,
      rangeTool,
      tagTool,
      // 考试成绩与操行数据同级敏感度,read 类 agent 一并可见
      examsTool,
      examGradesTool,
      studentGradesTool,
      gradingOverviewTool,
      gradingStudentTool,
    ],
    write: [
      addEventTool,
      addStudentTool,
      setStudentMetaTool,
      revertEventTool,
      createClassTool,
      updateClassTool,
      archiveClassTool,
      restoreClassTool,
      importStudentsTool,
      importGradesTool,
      setGradeTool,
      deleteExamTool,
      gradingFromFilesTool,
      gradingSetStrategyTool,
      gradingPublishTool,
    ],
    class: [listClassesTool, createClassTool, updateClassTool, archiveClassTool, restoreClassTool],
    import_students: [importStudentsTool],
    import_grades: [importGradesTool, setGradeTool, deleteExamTool],
    // 也可单独授予学业成绩(不需要整套 read)
    academics: [
      examsTool,
      examGradesTool,
      studentGradesTool,
      gradingOverviewTool,
      gradingStudentTool,
    ],
    grading: [
      gradingOverviewTool,
      gradingStudentTool,
      gradingFromFilesTool,
      gradingSetStrategyTool,
      gradingPublishTool,
    ],
    // 实验室是独立授权域：read/all 不隐含 lab_read，lab_read 也不隐含写入。
    lab_read: [
      labListRoomsTool,
      labGetUnitTool,
      labSearchItemsTool,
      labCheckExperimentTool,
      labListApplicationsTool,
    ],
    lab_write: [labImportSourceTool, labFillGapsTool, labUpsertItemTool, labDecideApplicationTool],
    // 批改管理同样是独立授权域,只授予 main:管理「批改作业」页里已有的任务
    // (改量规、归组、开批、重批、中止、导出、删除)。不隐含 grading 的读工具,grading 也不隐含它(ADR 0023)。
    grading_write: [...gradingManageTools],
    // 应用管理同样是独立授权域,只授予 main:读(app_status)不含写,写(app_manage)也不含读。
    app_read: [...appReadTools],
    app_manage: [...appManageTools],
  }

  for (const cap of capSet) {
    const matched = mapping[cap]
    if (matched) {
      for (const tool of matched) tools.add(tool)
    }
  }
  return Array.from(tools)
}
