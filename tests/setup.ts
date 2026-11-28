// =============================================================
// Vitest 全局 setup（P2-5）
// - 静默主进程 service 中的 console.error/warn（避免测试输出噪音）
// - 提供 vi.hoisted mock 占位（不在这里 import electron,
//   由具体 spec 按需 import 并 stub）
// - 渲染进程(jsdom): 确保 localStorage 可用(某些 Node 版本下 jsdom 不提供)
// =============================================================

import { vi } from 'vitest'

// 全量并行跑批时首次渲染/懒加载 chunk 可能远超 Testing Library 默认 1s。
// 仅 jsdom 项目加载 @testing-library/react，node 项目跳过。
if (typeof window !== 'undefined') {
  const { configure } = await import('@testing-library/react')
  configure({ asyncUtilTimeout: 10_000 })
}

// 渲染进程(jsdom): 确保 localStorage 可用
// 某些 Node.js 版本下 jsdom 不自动提供 localStorage,需要手动 polyfill
if (typeof globalThis !== 'undefined' && typeof window !== 'undefined' && !window.localStorage) {
  const store: Record<string, string> = {}
  const localStorageMock = {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = String(value)
    },
    removeItem: (key: string) => {
      delete store[key]
    },
    clear: () => {
      for (const key of Object.keys(store)) {
        delete store[key]
      }
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length
    },
  }
  Object.defineProperty(window, 'localStorage', {
    value: localStorageMock,
    writable: true,
    configurable: true,
  })
}

// 主进程 service 在 catch 块里有 console.error/warn
// 测试中只验证行为,不污染输出
//
// batch152: 静默不能变成"眼不见为净" —— 原实现把 console.error/warn 全吞掉,
// React 的关键告警(列表 key 重复 / 最大更新深度 / 渲染期更新他组件)与测试里
// 未处理的异常就此隐身,全量绿但页面其实在报警(历史问题 R20b-A1 就是这样
// 丢掉的)。现在把被静默的消息**收集**起来,命中下方违规清单即在对应测试后
// 抛错 —— 让"跑绿"同时意味着"没有已知的运行时告警"。
const VIOLATION_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /Encountered two children with the same key/i, label: '列表 key 重复' },
  { re: /Each child in a list should have a unique "key" prop/i, label: '列表缺少 key' },
  { re: /Maximum update depth exceeded/i, label: '更新死循环' },
  {
    re: /Cannot update a component \(`.*`\) while rendering a different component/i,
    label: '渲染期更新他组件',
  },
  // batch153: 非法 DOM 嵌套(<div> 套在 <p>/<button> 里等)——浏览器会静默
  // "纠正"结构,渲染结果与 React 树不一致,典型症状是样式错位/点击区域漂移;
  // 这类警告同样会被静默吞掉。
  { re: /validateDOMNesting/i, label: '非法 DOM 嵌套' },
]

/** 每个测试文件一个收集器(worker 内独立)。上限防坏循环吃内存 */
const suppressedMessages: string[] = []
const MAX_CAPTURED = 200

function stringifyConsoleArgs(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === 'string') return a
      if (a instanceof Error) return `${a.name}: ${a.message}`
      try {
        return JSON.stringify(a)
      } catch {
        return String(a)
      }
    })
    .join(' ')
}

const originalError = console.error
const originalWarn = console.warn

beforeAll(() => {
  console.error = (...args: unknown[]) => {
    // 标记为 SUPPRESS 前缀的允许打印
    if (args[0] && typeof args[0] === 'string' && args[0].startsWith('SUPPRESS:')) {
      originalError.apply(console, args)
      return
    }
    // 其余静默,但记录违规候选(供 afterEach 判定)
    if (suppressedMessages.length < MAX_CAPTURED) {
      suppressedMessages.push(stringifyConsoleArgs(args))
    }
  }
  console.warn = (...args: unknown[]) => {
    if (args[0] && typeof args[0] === 'string' && args[0].startsWith('SUPPRESS:')) {
      originalWarn.apply(console, args)
      return
    }
    if (suppressedMessages.length < MAX_CAPTURED) {
      suppressedMessages.push(stringifyConsoleArgs(args))
    }
  }
})

// 每个测试结束后检查本测试期间产生的告警;命中违规清单即失败。
// 用环境变量 CONSOLE_VIOLATIONS=warn 可临时降级为"只打印不失败"
// (排查大批历史告警时用),默认严格。
afterEach((ctx) => {
  if (suppressedMessages.length === 0) return
  const hits: string[] = []
  for (const msg of suppressedMessages) {
    const pattern = VIOLATION_PATTERNS.find((p) => p.re.test(msg))
    if (pattern) hits.push(`[${pattern.label}] ${msg.slice(0, 400)}`)
  }
  suppressedMessages.length = 0
  if (hits.length === 0) return
  const detail = hits.slice(0, 5).join('\n')
  if (process.env.CONSOLE_VIOLATIONS === 'warn') {
    process.stderr.write(`\n[console-violations] ${ctx.task.name}\n${detail}\n`)
    return
  }
  throw new Error(
    `运行时告警违规(${hits.length} 条,本测试期间 console.error/warn 命中违规清单):\n${detail}`,
  )
})

afterAll(() => {
  console.error = originalError
  console.warn = originalWarn
  vi.restoreAllMocks()
})
