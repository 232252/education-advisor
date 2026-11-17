// =============================================================
// shared/text-truncate — UTF-16 单元预算的码点安全截断(单一来源)
// batch96: clipMarkText/sanitizeFileName 等按 slice 截断可把 emoji
// 劈成孤立高代理(打印乱码/文件名损坏/平台拒收)。本函数保证截断点
// 不落在代理对中间: 恰为高代理时回退一格。
// 渠道出站(telegram/discord/dingtalk/feishu)各有历史实现,口径一致;
// 新代码一律用本函数,不再手写 slice。
// =============================================================

/**
 * 按 UTF-16 单元预算截断,不劈代理对。
 * - 不超预算原样返回;max<=0 返回空串(防呆)。
 * - 截断点恰为高代理(其低代理被切掉)时回退一格。
 */
export function truncateUtf16Safe(text: string, maxUnits: number): string {
  if (!Number.isFinite(maxUnits) || maxUnits <= 0) return ''
  if (text.length <= maxUnits) return text
  let end = Math.floor(maxUnits)
  const code = text.charCodeAt(end - 1)
  // 末位是高代理 → 它的低代理在预算外,整对丢弃
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return text.slice(0, end)
}
