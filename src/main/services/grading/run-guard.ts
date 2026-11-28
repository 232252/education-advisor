// =============================================================
// grading/run-guard — 每个批改任务的"全局互斥运行槽"
//
// batch176: batch174/175 修掉了 startGrading / regradePapers 各自的 TOCTOU,
// 但"识别归属(identify)"仍是裸奔,且三种作业之间没有互斥:
//   - 双击"识别归属" → 两份识别并行,同一卷被识别两次、assignPaper 互相覆盖;
//   - 识别进行中点"开始批改"(或反之)→ 一个在改卷面身份、一个在按身份批改,
//     批改用的 targets 是识别前的快照,批完又把识别结果当 pending 重批;
//   - 重改与识别同时进行 → 快照/重置交错。
// 这里用一个模块级 Map<taskId, kind> 做**同步**占位(检查与占位是同一语句),
// 各作业在入口 acquire、finally release(带所有权判断,不误删后续作业)。
//
// 冲突文案按"当前在跑什么"给出:批改/重改 → "该任务已在批改中"(沿用既有文案,
// 渲染层与既有测试依赖);识别 → "该任务正在识别归属中,请稍后再试"。
// =============================================================

export type GradingRunKind = 'grading' | 'regrade' | 'identify'

const CONFLICT_MESSAGE: Record<GradingRunKind, string> = {
  // 批改/重改沿用既有文案(渲染层与 batch174/175 的测试依赖)
  grading: '该任务已在批改中',
  regrade: '该任务已在批改中',
  identify: '该任务正在识别归属中,请稍后再试',
}

const runs = new Map<string, GradingRunKind>()

/** 当前正在跑什么(没有则 undefined) */
export function activeTaskRunKind(taskId: string): GradingRunKind | undefined {
  return runs.get(taskId)
}

/**
 * 同步占位。已有作业在跑且不在 allowKinds 白名单里 → 抛中文冲突错误。
 * 检查与写入在同一条同步路径上,不会出现"检查通过但未占位"的窗口。
 *
 * @param allowKinds 允许共存的作业类型(如批改作业内部调用识别时传 ['grading'])
 */
export function acquireTaskRun(
  taskId: string,
  kind: GradingRunKind,
  allowKinds: readonly GradingRunKind[] = [],
): void {
  const current = runs.get(taskId)
  if (current !== undefined && !allowKinds.includes(current)) {
    throw new Error(CONFLICT_MESSAGE[current])
  }
  runs.set(taskId, kind)
}

/** 释放占位(只在当前归属是自己时释放,避免误删后续作业) */
export function releaseTaskRun(taskId: string, kind: GradingRunKind): void {
  if (runs.get(taskId) === kind) runs.delete(taskId)
}

/** 测试用:清空所有占位 */
export function resetTaskRunsForTests(): void {
  runs.clear()
}
