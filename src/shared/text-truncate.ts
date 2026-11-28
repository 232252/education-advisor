// =============================================================
// shared/text-truncate — 码点安全截断(单一来源),两种预算:
//   UTF-16 单元(text-truncate 批次 96):批语 / 附件名等展示文本;
//   UTF-8 字节(batch205):落盘文件名 —— 文件系统上限 Windows 数 UTF-16 单元(255),
//   Linux 与多数 macOS 文件系统数 UTF-8 字节(255)。120 个汉字是 120 单元却是 360 字节。
// 按单元/字节 slice 都会把 emoji 劈成孤立高代理(打印乱码/文件名损坏/平台拒收)。
// 本函数保证截断点不落在码点中间: 恰为高代理 / 下一个码点放不下时整对丢弃。
// 渠道出站(telegram/discord/dingtalk/feishu)各有历史实现,口径一致;
// 新代码一律用本函数,不再手写 slice。
// 本模块同时被渲染进程引用,不能用 Buffer:字节数按码点手算。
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

/** 字符串的 UTF-8 字节数(与 Buffer.byteLength(s, 'utf8') 一致;孤立代理按 U+FFFD 记 3 字节)。 */
export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code < 0x10000) bytes += 3
    else bytes += 4
  }
  return bytes
}

/**
 * 按 UTF-8 字节预算截断,不劈码点。
 * - 不超预算原样返回;max<=0 / NaN 返回空串(防呆)。
 * - 下一个码点放不下就整个不要(emoji 4 字节,不会剩半个)。
 */
export function truncateUtf8Safe(text: string, maxBytes: number): string {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return ''
  if (utf8ByteLength(text) <= maxBytes) return text
  const budget = Math.floor(maxBytes)
  let bytes = 0
  let end = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    if (bytes + size > budget) break
    bytes += size
    end += char.length
  }
  return text.slice(0, end)
}
