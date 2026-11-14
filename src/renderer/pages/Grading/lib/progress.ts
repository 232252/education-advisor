// =============================================================
// 批改进度百分比 — total<=0 或非有限输入返回 0
// (index/total)*100 在 total=0 时为 NaN,模板成 'NaN%' 是非法 CSS
// 被丢弃 → 进度条 div 默认 width:auto 撑满,显示 100%(文本却 0%)。
// =============================================================

/** 计算 0-100 的整数进度百分比;total<=0 或非有限输入返回 0 */
export function progressPercent(index: number, total: number): number {
  if (!Number.isFinite(index) || !Number.isFinite(total) || total <= 0) return 0
  return Math.min(100, Math.round((index / total) * 100))
}
