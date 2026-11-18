// =============================================================
// 压缩触发余量自适应公式 — 主进程与渲染层共用,保证阈值口径一致
// 上限取 contextWindow 的 10%,下限 4096,且不超过用户设置的 reserveTokens。
// batch113: 再钳不超过窗口一半 — 小窗口(≤8192)下原下限 4096 会把
// threshold 压到 0 甚至负数,超窗永不压缩,每轮 API 上下文超限。
// =============================================================

/**
 * reserveTokens 自适应: min(max(4096, min(reserveTokens, floor(contextWindow*0.1))), floor(contextWindow/2))。
 * 渲染层上下文状态条与主进程 compaction-helper 必须共用本函数,
 * 否则 UI 阈值线与实际压缩时机背离(旧 UI 用 max 忽略用户值)。
 */
export function computeAdaptiveReserve(reserveTokens: number, contextWindow: number): number {
  // batch116: 非有限/≤0 窗口(目录模型缺字段 undefined/NaN)原 Math.floor(NaN)
  // 穿透返回 NaN,threshold 比较恒 false 自动压缩静默失效每轮超窗。
  // 渲染端有 modelContext>0 守卫,主进程同口径回退固定 reserve。
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return 4096
  const reserve = Number.isFinite(reserveTokens) ? reserveTokens : 4096
  const base = Math.max(4096, Math.min(reserve, Math.floor(contextWindow * 0.1)))
  return Math.min(base, Math.max(1, Math.floor(contextWindow / 2)))
}
