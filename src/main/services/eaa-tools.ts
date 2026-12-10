// =============================================================
// EAA Agent Tools — 入口(re-export)
// 将 EAA Bridge 包装为 pi-agent-core AgentTool
// Agent 可以调用这些工具来查询/操作学生操行数据
// 实现已拆分至 ./eaa/tools/(纯重构,逻辑逐字搬移,契约不变)
// =============================================================

export { AGENT_WRITABLE_SETTING_PATHS } from './agent/agent-setting-allowlist'
export { examGradesTool, examsTool, studentGradesTool } from './eaa/tools/academic-tools'
export { deleteExamTool, setGradeTool } from './eaa/tools/academic-write-tools'
export {
  archiveClassTool,
  createClassTool,
  importStudentsTool,
  listClassesTool,
  restoreClassTool,
  updateClassTool,
} from './eaa/tools/class-tools'
export { addEventTool, revertEventTool } from './eaa/tools/event-tools'
export { importGradesTool } from './eaa/tools/grade-import-tools'
export { gradingManageTools } from './eaa/tools/grading-manage-tools'
export {
  gradingFromFilesTool,
  gradingPublishTool,
  gradingSetStrategyTool,
} from './eaa/tools/grading-write-tools'
export {
  labDecideApplicationTool,
  labListApplicationsTool,
} from './eaa/tools/lab-application-tools'
export {
  labCheckExperimentTool,
  labFillGapsTool,
  labGetUnitTool,
  labImportSourceTool,
  labListRoomsTool,
  labReadTools,
  labSearchItemsTool,
  labUpsertItemTool,
  labWriteTools,
} from './eaa/tools/lab-tools'
export { historyTool, queryScoreTool, searchEventsTool, tagTool } from './eaa/tools/query-tools'
export {
  allEAATools,
  dangerousEAATools,
  getToolsByCapability,
} from './eaa/tools/registry'
export {
  codesTool,
  listStudentsTool,
  rangeTool,
  rankingTool,
  statsTool,
  summaryTool,
} from './eaa/tools/report-tools'
export { sanitizeArg, tokenizeQuery } from './eaa/tools/sanitize'
export {
  addStudentTool,
  deleteStudentTool,
  setStudentMetaTool,
} from './eaa/tools/student-tools'
