// =============================================================
// 模型页小字的可读性守卫（静态扫描）
// 2026-12-07 在真实窗口里对「模型与对话」页做了一轮文字对比度扫描
// （WCAG 2.1 AA：正文 ≥ 4.5:1），浅色 / 深色各一遍，量到的数字：
//   浅色：text-gray-400 在白底上 2.49:1；「已配置」绿字压浅绿底 2.5:1；
//         「刷新模型列表」1.73:1；「删除」2.6:1；「编辑」3.4:1
//   深色：dark:text-gray-500 在深色底上 3.3:1；空值的「—」（dark:text-gray-600）2.2:1
// jsdom 不算样式，所以按类名约定守。范围 = 这一轮重做的几块（服务商列表 / 当前模型卡 /
// 模型表 / 编辑表单 / 「更换模型」下拉 / 批改作业模型卡）：
//   ① 灰阶：浅色下不用 gray-400 当文字色；深色下不用 gray-500 / gray-600 当文字色。
//      次要文字写 text-gray-500 dark:text-gray-400（表格那种灰底上写 text-gray-600 dark:text-gray-400）。
//   ② 彩色 /20 的浅底（徽标、按钮）：浅色下的字用 -800、深色 -300。这套调色板（Tailwind v4）的
//      -700 比旧版浅，「已配置」用 -700 实测仍只有 3.8–4.0:1；
//      浅灰底（bg-gray-500/20）上的字用 gray-600，不用 gray-400 / gray-500。
//   ③ 非白底（表格的灰底、浅蓝的表单底）上的次要文字用 gray-600：gray-500 在那上面实测 4.39–4.44:1，压线不过。
// 侧边栏、本地模型区等别处沿用的旧写法不在这条守卫里，另开一轮。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..', '..', '..', '..')
const MODELS = 'src/renderer/pages/Models/components'
const SCOPED = [
  `${MODELS}/ProviderRow.tsx`,
  `${MODELS}/ProviderEditor.tsx`,
  `${MODELS}/ApiKeyField.tsx`,
  `${MODELS}/ProviderError.tsx`,
  `${MODELS}/CurrentModelCard.tsx`,
  `${MODELS}/ModelTable.tsx`,
  `${MODELS}/ModelRow.tsx`,
  `${MODELS}/CustomModelRow.tsx`,
  `${MODELS}/GradingModelCard.tsx`,
  'src/renderer/pages/Models/ModelsPage.tsx',
  'src/renderer/components/ModelSelector.tsx',
]

/**
 * 「文字颜色」的写法：text-gray-N 前面不能紧挨着字母 / 连字符（排除 border-gray-400、bg-gray-400），
 * 可以带 hover: / placeholder: 这类变体前缀；dark:text-gray-400 是推荐的深色写法，不算。
 */
const LOW_CONTRAST_GRAY = [
  {
    rule: /(?<![\w-])(?<!dark:(?:[a-z-]+:)?)text-gray-400(?![\w-])/g,
    why: '浅色下 gray-400 当文字色（白底上约 2.5:1）',
  },
  {
    rule: /(?<![\w-])dark:(?:[a-z-]+:)*text-gray-(?:500|600)(?![\w-])/g,
    why: '深色下 gray-500 / gray-600 当文字色（深色底上约 3.3:1 / 2.2:1）',
  },
]
const TINTED_BG = /bg-(red|amber|green|blue|purple|indigo)-(?:500|600)\/\d+/g
// 中性的浅灰底(bg-gray-500/20)上 gray-500 的字也压不住(约 3.9:1),要用 gray-600
const GRAY_TINT_BG = /bg-gray-500\/\d+/
const TEXT_ON_GRAY_TINT = /(^|[\s'"`])text-gray-(?:400|500)(?![\w-])/

describe('模型页小字的可读性 — 类名约定', () => {
  for (const file of SCOPED) {
    it(file, () => {
      const lines = readFileSync(join(ROOT, file), 'utf8').split(/\r?\n/)
      const violations: string[] = []
      lines.forEach((line, index) => {
        for (const { rule, why } of LOW_CONTRAST_GRAY) {
          rule.lastIndex = 0
          if (rule.test(line)) violations.push(`${index + 1}: ${why} → ${line.trim()}`)
        }
        if (GRAY_TINT_BG.test(line) && TEXT_ON_GRAY_TINT.test(line)) {
          violations.push(
            `${index + 1}: 浅灰底上用了 gray-400 / gray-500 的字（约 2.5–3.9:1）→ ${line.trim()}`,
          )
        }
        for (const match of line.matchAll(TINTED_BG)) {
          const tinted = new RegExp(`(^|[\\s'"\`])text-${match[1]}-(?:500|600|700)(?![\\w-])`)
          if (tinted.test(line)) {
            violations.push(
              `${index + 1}: 彩色 /20 的浅底上用了 -500 / -600 / -700 的字（约 2.5–4:1）→ ${line.trim()}`,
            )
          }
        }
      })
      expect(violations, violations.join('\n')).toEqual([])
    })
  }
})
