// =============================================================
// Utility Tools — Agent 通用辅助工具
// 时间、计算、编码等基础能力
// =============================================================

import type { AgentTool } from '@main/services/llm-contracts'
import { Type } from 'typebox'
import { errText } from '../utils/err-text'
import { textResult } from './eaa/tools/shared'

// =============================================================
// Schema 定义
// =============================================================

const currentTimeParams = Type.Object({
  timezone: Type.Optional(Type.String({ description: '时区，如 Asia/Shanghai（默认系统时区）' })),
})

const calculateParams = Type.Object({
  expression: Type.String({
    description: '数学表达式，如 "3 * 22"、"(198 + 170 + 156) / 3"、"29 - 6"',
  }),
})

// =============================================================
// 1. 获取当前时间
// =============================================================

const WEEKDAYS_CN = ['日', '一', '二', '三', '四', '五', '六']

export const getCurrentTimeTool: AgentTool<typeof currentTimeParams> = {
  name: 'get_current_time',
  label: '获取当前时间',
  description:
    '获取当前的日期和时间，包括星期几、是否工作日/周末。用于需要知道"今天几号"、"星期几"、"现在几点"等场景。',
  parameters: currentTimeParams,
  execute: async (_toolCallId, params) => {
    const now = new Date()
    // batch55: 模型常幻觉 timezone:"UTC+8"/"GMT+8",Intl.DateTimeFormat
    // 抛 RangeError 未捕获 → 工具中途失败。先校验,非法回退系统/上海。
    const fallbackTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    let tz = params.timezone || fallbackTz
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
    } catch {
      tz = fallbackTz
    }

    // 修复: 使用指定时区计算星期几,而非 now.getDay()(系统时区)
    // 否则当 tz 与系统时区不同时,星期几和是否周末可能不正确
    const weekdayStr = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
    }).format(now)
    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    }
    const dayOfWeek = weekdayMap[weekdayStr] ?? now.getDay()
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6

    // 主日期/时间行必须取目标时区的本地值 — 此前用 toISOString()(UTC)当主行,
    // 东八区 0:00-7:59 之间"日期"会比真实日期早一天,周报周期/区间查询全被带偏
    const localDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now)
    const localTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(now)
    const iso = now.toISOString()

    return textResult(
      `🕐 当前时间\n` +
        `日期: ${localDate}\n` +
        `时间: ${localTime}\n` +
        `星期: ${WEEKDAYS_CN[dayOfWeek]}\n` +
        `类型: ${isWeekend ? '周末' : '工作日'}\n` +
        `时区: ${tz}\n` +
        `ISO: ${iso}\n` +
        `注: 日期/时间行为 ${tz} 本地时间;ISO 行为 UTC,两者可能相差一天,以本地行为准`,
    )
  },
}

// =============================================================
// 2. 数学计算器
// =============================================================

/**
 * 安全的数学表达式求值
 * 只允许: 数字、四则运算、括号、小数点、空格、常用数学函数
 * 禁止: 变量、赋值、函数调用（Math.* 白名单）、控制流
 */
function safeEval(expr: string): number {
  // 预处理：替换中文/全角符号
  let cleaned = expr
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/＋/g, '+')
    .replace(/－/g, '-')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',')
    .trim()

  // 白名单检查：只允许数字、运算符、括号、空格、小数点、百分号
  // 以及 Math.abs, Math.round, Math.ceil, Math.floor, Math.sqrt, Math.pow, Math.min, Math.max
  const allowedPattern = /^[\d+\-*/().,%\s]+$/
  // 注意:必须使用 'g' 标志,否则多组 Math.xxx 调用只会替换第一组,
  // 剩余的 Math.xxx 会被 allowedPattern 判定为含字母字符而错误拒绝。
  // 例: Math.min(1,2) + Math.max(3,4) 需要 g 标志才能全部替换为 0。
  const mathFuncPattern = /\b(Math\.(abs|round|ceil|floor|sqrt|pow|min|max|log|log2|log10))\b/g

  // 先移除合法的 Math.xxx 调用再检查
  const withoutMath = cleaned.replace(mathFuncPattern, '0')

  if (!allowedPattern.test(withoutMath)) {
    throw new Error(
      `表达式包含不允许的字符。支持: 数字、四则运算 (+-×÷)、括号、百分比,以及 Math.abs/round/ceil/floor/sqrt/pow/min/max/log/log2/log10。\n表达式: ${expr}`,
    )
  }

  // 将百分号转为除法
  cleaned = cleaned.replace(/(\d+\.?\d*)%/g, '($1/100)')

  // 安全检查：不允许连续的运算符（如 ++, --, **）
  // 但要允许一元负号: "100 + -5"、"3 * -2"、"5 - -1" 中的 +-/ *-/ --/ /- 是合法的。
  // 先归一化:把 "运算符 + 一元减" 折叠掉,再检查是否还有连续运算符。
  const opsForCheck = cleaned
    .replace(/\s/g, '')
    .replace(/\(-/g, '(0-')
    .replace(/[+\-*/]-/g, (m) => m[0])
  if (/[+\-*/]{2,}/.test(opsForCheck)) {
    throw new Error('表达式包含连续运算符，请检查语法')
  }

  try {
    // 使用 Function 构造器在隔离作用域中求值
    const fn = new Function(`"use strict"; return (${cleaned});`)
    const result = fn()

    if (typeof result !== 'number' || !Number.isFinite(result)) {
      throw new Error(`计算结果无效: ${result}`)
    }

    return result
  } catch (err) {
    throw new Error(`计算失败: ${errText(err)}\n表达式: ${expr}`)
  }
}

export const calculateTool: AgentTool<typeof calculateParams> = {
  name: 'calculate',
  label: '数学计算',
  description:
    '计算数学表达式。支持加减乘除、括号、百分比,以及 Math.abs/round/ceil/floor/sqrt/pow/min/max/log/log2/log10 函数。例如: "3 * 22"、"(198 + 170 + 156) / 3"、"100 * 85%"、"Math.max(85, 90)"',
  parameters: calculateParams,
  execute: async (_toolCallId, params) => {
    const result = safeEval(params.expression)

    // 格式化结果：整数不显示小数，浮点数最多6位
    const formatted = Number.isInteger(result)
      ? String(result)
      : Number(result.toFixed(6)).toString()

    return textResult(`🧮 ${params.expression} = ${formatted}`)
  },
}

// =============================================================
// 导出：所有实用工具
// =============================================================

// biome-ignore lint/suspicious/noExplicitAny: TSchema constraint requires any
export const allUtilityTools: AgentTool<any>[] = [getCurrentTimeTool, calculateTool]
