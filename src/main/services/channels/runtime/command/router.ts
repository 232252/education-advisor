// =============================================================
// channels/runtime/command/router — 斜杠命令路由器
// (M2 从 feishu-bot/command-router.ts 上提,行为不变;原文件改为 re-export 壳)
// "/命令 参数" 路由与渠道无关:命令批在 chat-queue 直通快路径分发。
//
// 设计:
//   - parseCommand():  纯函数,只做文本解析(可单测,无副作用)
//   - CommandRouter:   可扩展注册表,register/dispatch
//   - CommandContext:  能力注入接口(EAA / Agent 列表 / Agent 运行)
//                      由各渠道装配方提供实现,避免本模块直接依赖
//                      主进程单例,保持可在 vitest 中直接测试。
// =============================================================

import { truncateUtf16Safe } from '@shared/text-truncate'
import { errText } from '../../../../utils/err-text'
import { type EAAResult, getErrorMessage } from '../../../eaa/types'

/** 命令解析结果 */
interface ParsedCommand {
  command: string // 不含 '/',已转小写
  args: string[] // 按空白拆分的参数
  rawArgs: string // 原始参数字符串(保留引号等)
}

/**
 * 解析一行文本是否为斜杠命令。
 * @returns 命令对象;若不是命令(不以 / 开头)返回 null。
 * @example
 *   parseCommand('/help')           → { command: 'help', args: [], rawArgs: '' }
 *   parseCommand('/score 张三')      → { command: 'score', args: ['张三'], rawArgs: '' }
 *   parseCommand('你好')            → null
 */
export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  // 去掉前导 '/'
  const body = trimmed.slice(1).trim()
  if (body.length === 0) return { command: '', args: [], rawArgs: '' }
  // 按空白拆分:第一段是命令名(转小写,使命令大小写不敏感),其余是参数
  const spaceIdx = body.search(/\s/)
  let command: string
  let rawArgs: string
  if (spaceIdx === -1) {
    command = body
    rawArgs = ''
  } else {
    command = body.slice(0, spaceIdx)
    rawArgs = body.slice(spaceIdx + 1).trim()
  }
  const args = rawArgs.length > 0 ? rawArgs.split(/\s+/) : []
  return { command: command.toLowerCase(), args, rawArgs }
}

/**
 * 命令运行所需的能力上下文。
 * 由各渠道装配方在构造时注入实现,避免本模块直接 import 主进程单例。
 */
export interface CommandContext {
  /** 执行 EAA 子命令(如 dashboard/score/ranking) */
  runEAA: (command: string, args?: string[]) => Promise<EAAResult>
  /** 列出可用 Agent */
  listAgents: () => Array<{ id: string; name: string; description?: string }>
  /** 用文本提示运行默认 Agent,返回完整回复文本 */
  runAgent: (prompt: string) => Promise<string>
}

/** 单个命令的处理器:接收参数 + 上下文,返回回复文本 */
type CommandHandler = (parsed: ParsedCommand, ctx: CommandContext) => Promise<string>

interface CommandEntry {
  name: string
  description: string
  handler: CommandHandler
}

/** 斜杠命令路由器 */
export class CommandRouter {
  private commands = new Map<string, CommandEntry>()

  /** 注册一个命令(命令名自动转小写) */
  register(name: string, description: string, handler: CommandHandler): this {
    this.commands.set(name.toLowerCase(), { name: name.toLowerCase(), description, handler })
    return this
  }

  /** 列出所有已注册命令(用于 /help) */
  list(): Array<{ name: string; description: string }> {
    return Array.from(this.commands.values()).map((c) => ({
      name: c.name,
      description: c.description,
    }))
  }

  /**
   * 尝试分发一段文本。
   * @returns 回复文本;若文本不是斜杠命令返回 null(调用方应转给 Agent 对话)。
   */
  async dispatch(text: string, ctx: CommandContext): Promise<string | null> {
    const parsed = parseCommand(text)
    if (!parsed) return null
    if (parsed.command === '') {
      return '请输入命令,例如 /help 查看可用命令。'
    }
    const entry = this.commands.get(parsed.command)
    if (!entry) {
      return `未知命令: /${parsed.command}\n输入 /help 查看可用命令。`
    }
    try {
      return await entry.handler(parsed, ctx)
    } catch (err) {
      const msg = errText(err)
      return `命令 /${parsed.command} 执行失败: ${msg}`
    }
  }
}

// -------------------------------------------------------------
// 内置命令注册 — 直接接现有 EAA / Agent 能力,不重新造轮子。
// -------------------------------------------------------------

const TEXT_PREVIEW_LIMIT = 1800 // 单条文本消息建议上限 ~4000 字符,留余量

function truncate(text: string, limit = TEXT_PREVIEW_LIMIT): string {
  if (text.length <= limit) return text
  // batch117: 码点边界回退 — 原裸 slice 在第 1800 单元恰为高代理时
  // 劈开 emoji/扩展 CJK 代理对,IM 回复乱码(与 feishu alerts 同口径)。
  return `${truncateUtf16Safe(text, limit)}\n…(共 ${text.length} 字,已截断)`
}

function formatEAA(result: EAAResult): string {
  if (!result.success) {
    return `执行失败: ${getErrorMessage(result)}`
  }
  if (typeof result.data === 'string') {
    return truncate(result.data.trim()) || '(无输出)'
  }
  // batch134: != null 兼判 undefined — CLI JSON 缺 data 键时
  // JSON.stringify(undefined) 返回 undefined,truncate(undefined).length
  // TypeError 被 catch 误报"执行失败"(batch133 == null 同族)。
  if (result.data != null) {
    return truncate(JSON.stringify(result.data, null, 2))
  }
  return '(执行成功,但无输出数据)'
}

/** 注册所有内置命令,返回配置好的 router 实例 */
export function createDefaultRouter(): CommandRouter {
  const router = new CommandRouter()

  router.register('help', '查看所有可用命令', async (_p, ctx) => {
    const cmds = router.list()
    const lines = cmds.map((c) => `/${c.name} — ${c.description}`)
    const agentLines = ctx.listAgents().map((a) => `• ${a.id} (${a.name})`)
    return [
      '可用斜杠命令:',
      ...lines,
      '',
      '也可以直接发文字跟我对话,我会调用教育 Agent 回答。',
      '',
      '可用 Agent:',
      ...(agentLines.length > 0 ? agentLines : ['(暂无可用 Agent)']),
    ].join('\n')
  })

  router.register('echo', '回显你发送的内容(测试用)', async (p) => {
    return p.rawArgs || '(空)'
  })

  router.register('agents', '列出所有可用 Agent', async (_p, ctx) => {
    const agents = ctx.listAgents()
    if (agents.length === 0) return '当前没有可用的 Agent。'
    const lines = agents.map(
      (a) => `• ${a.id} — ${a.name}${a.description ? `: ${a.description}` : ''}`,
    )
    return `共 ${agents.length} 个 Agent:\n${lines.join('\n')}`
  })

  router.register('dashboard', '查看操行数据概览', async (_p, ctx) => {
    const result = await ctx.runEAA('dashboard')
    return formatEAA(result)
  })

  router.register('score', '查看某学生操行分数,用法: /score 张三', async (p, ctx) => {
    if (p.args.length === 0) return '请提供学生姓名,例如: /score 张三'
    const result = await ctx.runEAA('score', p.args)
    return formatEAA(result)
  })

  router.register('ranking', '查看操行排行榜', async (_p, ctx) => {
    const result = await ctx.runEAA('ranking')
    return formatEAA(result)
  })

  router.register('stats', '查看操行统计数据', async (_p, ctx) => {
    const result = await ctx.runEAA('stats')
    return formatEAA(result)
  })

  router.register('list', '列出所有学生', async (_p, ctx) => {
    const result = await ctx.runEAA('list-students')
    return formatEAA(result)
  })

  return router
}
