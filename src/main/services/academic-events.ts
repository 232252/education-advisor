// =============================================================
// Academic 进程内事件 — batch86
// batchSetGrades 排名合并会顺带改写组内其他学生的 classRank,
// 但这些学生不在调用方的缓存失效名单里。服务层经此事件广播,
// 缓存层(ipc/academic/cache)订阅后自行失效。
// 独立小模块:服务层不反向依赖 IPC,既有测试对 academic-service
// 的部分 mock 也不受订阅接线影响。
// =============================================================

type GradesSyncedListener = (studentNames: string[]) => void
const gradesSyncedListeners = new Set<GradesSyncedListener>()

/** 订阅排名同步写盘事件;返回取消订阅函数 */
export function onAcademicGradesSynced(listener: GradesSyncedListener): () => void {
  gradesSyncedListeners.add(listener)
  return () => gradesSyncedListeners.delete(listener)
}

/** 广播排名同步涉及的学生名单(空名单不发) */
export function emitAcademicGradesSynced(studentNames: string[]): void {
  if (studentNames.length === 0) return
  for (const listener of gradesSyncedListeners) {
    try {
      listener(studentNames)
    } catch {
      /* 订阅方异常不阻断写盘主流程 */
    }
  }
}
