// =============================================================
// EAA Bridge — 命令分类
// 命令名 → JSON/文本输出类型、写命令集合、参数脱敏与 args 构建
// 从 eaa-bridge.ts 拆分(纯重构,逻辑逐字搬移)
// =============================================================

import type { EAACommand } from './types'

/**
 * R2-23: 命令分类表与 core/eaa-cli/src/main.rs Commands 枚举逐项对齐。
 * 此前 JSON_COMPATIBLE_COMMANDS 含 list/get/query/report/find/show/status 等
 * 并不存在的子命令(防御性遗留,误导维护者),已删除。
 * 全局选项 --output json 仅在分析/查询类命令追加。
 */
/** 已知会产生 JSON 输出的命令(追加 --output json) */
export const JSON_COMPATIBLE_COMMANDS = new Set<string>([
  'doctor', // 健康检查结构化输出
  'info',
  'validate',
  'replay',
  'history',
  'ranking',
  'score',
  'codes',
  'search',
  'stats',
  'tag',
  'range',
  'summary',
  'list-students',
  // 实验室台账命令统一输出 JSON；读写均经桥串行，避免 import/apply 与查询交错。
  'lab',
])

/** 已知会产生文本/文件输出的命令(不追加 --output json) */
export const TEXT_OUTPUT_COMMANDS = new Set<string>([
  'export', // 输出 CSV/JSONL/HTML 文件
  'dashboard', // 生成 HTML 文件
  'rebuild-cache', // 进度文本
  'privacy', // 隐私子命令(嵌套命令有自己的输出格式)
  'add',
  'revert',
  'add-student',
  'delete-student',
  'set-student-meta',
  'import',
  'init', // 首次初始化 R2 后已并入 schema 初始化链,保留分类
  'load',
  'enable',
  'disable',
])

/** 所有其他命令均视为 JSON 兼容命令，自动追加 --output json */

/**
 * RISK 7 修复: 需要串行化的写命令集合(基于 TEXT_OUTPUT_COMMANDS 中会修改数据的命令)。
 * 读命令可并发执行。
 */
export const WRITE_COMMANDS = new Set<string>([
  'add',
  'add-student',
  'delete-student',
  'set-student-meta',
  'revert',
  'import',
  'init',
  'privacy',
  // replay 全量重放事件重建分数/排名 — 是写操作,需串行化,
  // 成功后经写钩子失效读缓存(此前被当静态读缓存 30s,二次点击不执行)
  'replay',
  // lab 子命令里有写入；桥层只看到顶层命令，统一串行化最稳妥。
  'lab',
])

/**
 * High 修复: 对包含敏感信息(密码)的命令参数做脱敏,避免泄露到日志文件。
 * privacy init/load/disable 命令的位置参数 0/1 是明文密码,需要替换为 ***。
 * 纯函数,不依赖实例状态,方便单测。
 *
 * @param command EAA 命令名(如 'privacy')
 * @param args 参数数组
 * @param includesCommand args[0] 是否是命令名(即 args 结构为 ['privacy', 'init', 'password'])
 *                        false: args 结构为 ['init', 'password'](cmd.args)
 *                        true:  args 结构为 ['privacy', 'init', 'password'](full args)
 */
export function sanitizeArgsForLog(
  command: string,
  args: readonly string[],
  includesCommand = false,
): string[] {
  if (command !== 'privacy') return [...args]
  // privacy 子命令结构:
  //   includesCommand=false: [subcommand, ...args]  (cmd.args)
  //   includesCommand=true:  [command, subcommand, ...args]  (full args)
  const sub = includesCommand ? args[1] : args[0]
  const PASSWORD_CMDS = new Set(['init', 'load', 'disable'])
  if (!PASSWORD_CMDS.has(sub)) return [...args]
  if (includesCommand) {
    // full args: ['privacy', 'init', 'password', ...] → ['privacy', 'init', '***', ...]
    if (args.length >= 3) {
      return [args[0], args[1], '***', ...args.slice(3)]
    }
  } else {
    // cmd.args: ['init', 'password', ...] → ['init', '***', ...]
    if (args.length >= 2) {
      return [args[0], '***', ...args.slice(2)]
    }
  }
  return [...args]
}

/**
 * 根据命令分类构建传给 eaa 二进制的完整参数数组
 * (决定是否追加 --output json;提取自 EAABridge._doExecute,逻辑逐字保留)。
 */
export function buildCommandArgs(cmd: EAACommand): string[] {
  // 根据命令名决定是否追加 --output json
  let args: string[]
  if (cmd.jsonOutput === true) {
    args = [cmd.command, ...cmd.args, '--output', 'json']
  } else if (cmd.jsonOutput === false) {
    args = [cmd.command, ...cmd.args]
  } else if (JSON_COMPATIBLE_COMMANDS.has(cmd.command)) {
    args = [cmd.command, ...cmd.args, '--output', 'json']
  } else if (TEXT_OUTPUT_COMMANDS.has(cmd.command)) {
    args = [cmd.command, ...cmd.args]
  } else {
    // 未知命令：默认追加 --output json（所有 EAA 命令都支持全局 -O/--output 选项）
    args = [cmd.command, ...cmd.args, '--output', 'json']
  }
  return args
}
