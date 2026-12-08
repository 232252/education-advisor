// =============================================================
// EAA Bridge — 输出解析
// stdout JSON 提取 / 空输出错误归一化 / export --help 格式解析
// 从 eaa-bridge.ts 拆分(纯重构,逻辑逐字搬移)
// =============================================================

import type { EAAResult } from './types'
import { SUPPORTED_EXPORT_FORMATS } from './types'

/**
 * 解析子进程输出为 EAAResult(提取自 EAABridge._doExecute 的 close 处理,逻辑逐字保留)。
 * @param expectsJson 是否追加了 --output json(仅此时尝试 JSON.parse)
 */
export function parseProcessOutput<T>(
  stdout: string,
  stderr: string,
  exitCode: number,
  expectsJson: boolean,
): EAAResult<T> {
  const success = exitCode === 0

  // 解析 stdout：仅当追加了 --output json 时尝试 JSON.parse
  if (expectsJson) {
    // P1-9 修复: 并发文件锁竞争时 eaa 二进制可能退出码 0 但 stdout 为空。
    // 此时 JSON.parse('') 抛错, 旧逻辑把 success 保持为 true 并返回 data: null,
    // 导致上层工具误判为"成功但无数据"。这里把"空 stdout + 退出码 0"标记为可重试失败,
    // 用 stderr 携带 EAA_EMPTY_STDOUT 标记, execute() 会据此触发重试。
    // 注: 仅在 exitCode === 0 时标记, exitCode != 0 的失败已正确反映无需重试。
    if (success && stdout.trim() === '') {
      const retryHint = stderr.trim() ? `${stderr}\n[EAA_EMPTY_STDOUT]` : '[EAA_EMPTY_STDOUT]'
      return { success: false, data: null, stderr: retryHint, exitCode }
    }
    try {
      const value = JSON.parse(stdout) as T
      return { success, data: value, stderr, exitCode }
    } catch {
      // 退出码非 0:失败已由 exitCode 反映,原因在 stderr 里原样带回。这里不加标记——
      // 每条失败的 JSON 命令都会经过这一支,加了老师看到的就是「…(os error 183) [EAA_BAD_JSON]」。
      if (!success) return { success: false, data: null, stderr, exitCode }
      // 防呆: 退出码 0 但非空 stdout JSON 解析失败(CLI 警告混入/输出截断),
      // 旧逻辑保持 success:true + data:null,上层 extractData 落"(无数据)",
      // eaa_score 误报"该生无操行记录"。标记为失败(可诊断),与空 stdout 同族。
      const hint = stderr.trim() ? `${stderr}\n[EAA_BAD_JSON]` : '[EAA_BAD_JSON]'
      return { success: false, data: null, stderr: hint, exitCode }
    }
  }

  // 非 JSON 命令：直接返回原始文本作为 data
  return {
    success,
    data: (stdout.trim() || stderr.trim()) as T | null,
    stderr,
    exitCode,
  }
}

/**
 * 从 `eaa export --help` 输出中解析支持的格式。
 * 帮助文本通常包含类似 "导出格式: csv(默认), jsonl, html" 的描述。
 *
 * R29-2 修复: 之前 knownFormats 包含 'json', 但 EAA Rust 二进制实际不支持 json 导出
 * (cmd_export 只支持 csv/jsonl/html)。帮助文本中可能出现 "JSON" 字样(如描述 jsonl 时),
 * 导致误判。现在只检测静态列表中已确认支持的格式, 避免误报。
 */
export function parseExportFormatsFromHelp(helpText: string): string[] {
  const found: string[] = []

  // 只检测静态列表中已确认支持的格式, 不猜测新格式
  for (const fmt of SUPPORTED_EXPORT_FORMATS) {
    // 使用 word boundary 确保不匹配子串（如 "csv" 不匹配 "csvfile"）
    const regex = new RegExp(`\\b${fmt}\\b`, 'i')
    if (regex.test(helpText)) {
      found.push(fmt)
    }
  }

  // 防呆: 不再无条件补全静态列表 — 旧实现第二循环把未匹配的格式全部塞回,
  // 导致解析永远返回全量、"动态探测"形同虚设(帮助文本变化也察觉不到)。
  // 探测不到任何格式时返回空, 由编排层 probeExportFormats 降级到静态列表。
  return found
}
