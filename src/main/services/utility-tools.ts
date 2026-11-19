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
 * batch113: 百分号展开 — 数字字面量后缀 % 展开为 (N/100);
 * 闭括号后缀 % 把「整个配对括号组」包进 ((...)/100)。
 * 原 /(\d+\.?\d*)%/ 全局替换会把 Math.round(85.5)% 的参数改写成
 * (85.5/100) → 实算 Math.round(0.855)=1,静默错 100 倍。
 * 从右向左处理,插入的括号不影响尚未处理的左侧下标。
 */
function expandPercent(input: string): string {
  let s = input
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] !== '%') continue
    const prev = s[i - 1]
    // 闭括号优先: `Math.round(85.5)%` 的 % 前是 ')' 不是数字 —
    // 把整个配对括号组包进 ((...)/100);若括号组是函数调用的参数括号,
    // 须连同函数名整体除百(否则 Math.round((85.5)/100)=1 而非 0.86)。
    if (prev === ')') {
      let depth = 0
      let k = i - 1
      for (; k >= 0; k--) {
        if (s[k] === ')') depth++
        else if (s[k] === '(') {
          depth--
          if (depth === 0) break
        }
      }
      if (k < 0) throw new Error(`百分号前的括号不配对，请检查语法\n表达式: ${input}`)
      // 函数名识别: 括号起点左侧紧邻白名单函数名(注意 log2/log10 尾数字,
      // 不能用 \b 收尾)。命中则把函数名并入分组起点。
      const fname = s
        .slice(0, k)
        .match(/Math\.(abs|round|ceil|floor|sqrt|pow|min|max|log|log2|log10)\s*$/)
      const start = fname ? k - fname[0].length : k
      const group = s.slice(start, i)
      s = `${s.slice(0, start)}(${group}/100)${s.slice(i + 1)}`
      i = start
      continue
    }
    if (prev !== undefined && /[\d.]/.test(prev)) {
      let j = i - 1
      while (j >= 0 && /[\d.]/.test(s[j])) j--
      const num = s.slice(j + 1, i)
      s = `${s.slice(0, j + 1)}(${num}/100)${s.slice(i + 1)}`
      i = j + 1
      continue
    }
    throw new Error(`百分号位置无效，须紧跟数字或闭括号\n表达式: ${input}`)
  }
  return s
}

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

  // batch131: 剥除数字字面量内千分位逗号 — 白名单放行 ,(为 Math.min 参数),
  // new Function 把 '1,234' 当逗号运算符求值得 234,教师输入千分位总分
  // 静默错一个量级。仅剥「数字,三位数字」形态,函数参数逗号不受影响。
  cleaned = cleaned.replace(/(\d),(?=\d{3}(?!\d))/g, '$1')

  // 白名单检查：只允许数字、运算符、括号、空格、小数点、百分号
  // 以及 Math.abs, Math.round, Math.ceil, Math.floor, Math.sqrt, Math.pow, Math.min, Math.max
  const allowedPattern = /^[\d+\-*/().,%\s]+$/
  // 注意:必须使用 'g' 标志,否则多组 Math.xxx 调用只会替换第一组,
  // 剩余的 Math.xxx 会被 allowedPattern 判定为含字母字符而错误拒绝。
  // 例: Math.min(1,2) + Math.max(3,4) 需要 g 标志才能全部替换为 0。
  // batch113: 尾部 \b 改 (?=\s*\() 前瞻 — `Math.abs(-50)%` 中函数名后是
  // '(' 没问题,但原 \b 在 `Math.abs(-50)%` 整体替换时受 )% 边界影响误拒;
  // 前瞻只认「函数名+左括号」,语义更精确。
  const mathFuncPattern =
    /\b(Math\.(abs|round|ceil|floor|sqrt|pow|min|max|log|log2|log10))(?=\s*\()/g

  // 先移除合法的 Math.xxx 调用再检查
  const withoutMath = cleaned.replace(mathFuncPattern, '0')

  if (!allowedPattern.test(withoutMath)) {
    throw new Error(
      `表达式包含不允许的字符。支持: 数字、四则运算 (+-×÷)、括号、百分比,以及 Math.abs/round/ceil/floor/sqrt/pow/min/max/log/log2/log10。\n表达式: ${expr}`,
    )
  }

  // 将百分号转为除法。
  // batch113: 原 /(\d+\.?\d*)%/ 会把 Math.round(85.5)% 的参数改写成
  // (85.5/100) → 实算 Math.round(0.855)=1,教师期望 0.86,静默错 100 倍。
  // 改为: 百分号只作用于「数字字面量」或「完整闭括号组」之后 —
  // 数字后缀 % 仅当 % 前不是 ')' 时按字面量展开;')%' 则把整个闭括号组
  // 包进 (.../100)。用配对扫描找 ')' 对应的 '(' 起点。
  cleaned = expandPercent(cleaned)

  // 安全检查：不允许连续的运算符（如 ++, --, **）
  // 但要允许一元负号: "100 + -5"、"3 * -2"、"5 - -1" 中的 +-/ *-/ --/ /- 是合法的。
  // 先归一化:把 "运算符 + 一元减" 折叠掉,再检查是否还有连续运算符。
  // batch113: 百分号展开后 `50% + -3` → `(50/100) + -3`,)+- 中的一元减
  // 同样合法,归一补 ) 后运算符+减号折叠。
  const opsForCheck = cleaned
    .replace(/\s/g, '')
    .replace(/\(-/g, '(0-')
    .replace(/\)([+\-*/])-/g, ')$1')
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
