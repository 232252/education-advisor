// =============================================================
// batch 144 — 批改域公共件(llm-json / prompt-shared / llm-message)
// 这三块此前在 grading-pipeline / staged-pipeline / extreme-pipeline /
// rubric-extract / rubric-refine / quad-cv 里各复制一份,行为靠"逐处同步"
// 维护。抽成共享模块后,本测试直接锁住契约,防止未来又有人在某个 pipeline
// 里写回私货版本(复制件漂移是静默的:单测各自绿,线上行为不一致)。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  extractFirstCodeFence,
  jsonCandidates,
  parseLlmJson,
  stripAnchoredCodeFence,
} from '../../src/main/services/grading/llm-json'
import {
  clampUnit,
  formatPresetMarks,
  gradingModeLabel,
  MODE_RULES,
  normalizeGradingMode,
} from '../../src/main/services/grading/prompt-shared'
import { extractAssistantResult, extractAssistantText } from '../../src/main/services/grading/llm-message'
import type { AssistantMessage } from '../../src/main/services/llm-contracts'
import type { RubricQuestion } from '../../src/shared/types'

describe('llm-json — 模型输出容错解析阶梯', () => {
  it('裸 JSON / 围栏 JSON / 散文包裹 JSON 都能解析', () => {
    expect(parseLlmJson('{"a":1}', '批改输出')).toEqual({ a: 1 })
    expect(parseLlmJson('```json\n{"a":2}\n```', '批改输出')).toEqual({ a: 2 })
    expect(parseLlmJson('好的,结果如下:\n{"a":3}\n以上。', '批改输出')).toEqual({ a: 3 })
  })

  it('截断/尾逗号走修复解析(与三处调用方同一容错阶梯)', () => {
    expect(parseLlmJson('{"a":1,}', '批改输出')).toEqual({ a: 1 })
    expect(parseLlmJson('结果: {"a":1,} 完毕', '批改输出')).toEqual({ a: 1 })
  })

  it('无法修复的畸形 JSON → 统一业务文案(不把底层 JSON 报错抛给教师)', () => {
    expect(() => parseLlmJson('模型胡言乱语', '批改输出')).toThrow('批改输出不是有效 JSON')
    expect(() => parseLlmJson('模型胡言乱语', '识别输出')).toThrow('识别输出不是有效 JSON')
    expect(() => parseLlmJson('模型胡言乱语', '细化输出')).toThrow('细化输出不是有效 JSON')
    // 括号都不闭合(修复阶梯不补括号)也不得泄漏 JSON.parse 原生文案
    expect(() => parseLlmJson('{"a":1,"b":[1,2,', '批改输出')).toThrow('批改输出不是有效 JSON')
  })

  it('评语里出现 ``` 不被剥坏(batch81 全局 replace 同型漏网的回归锚)', () => {
    const payload = '{"questions":[{"questionId":"q-1","comment":"评语:代码块 ```py print(1)``` 未化简"}]}'
    expect(parseLlmJson(payload, '批改输出')).toMatchObject({
      questions: [{ comment: '评语:代码块 ```py print(1)``` 未化简' }],
    })
    // 整段被围栏包裹 + 内容里另有 ``` —— 锚定剥外层,内层原样保留
    const fenced = `\`\`\`json\n${payload}\n\`\`\``
    expect(parseLlmJson(fenced, '批改输出')).toMatchObject({
      questions: [{ comment: '评语:代码块 ```py print(1)``` 未化简' }],
    })
  })

  it('jsonCandidates: 有散文时提供全文与大括号片段两个候选;无大括号只给全文', () => {
    expect(jsonCandidates('前言 {"a":1} 后记')).toEqual(['前言 {"a":1} 后记', '{"a":1}'])
    expect(jsonCandidates('没有大括号')).toEqual(['没有大括号'])
  })

  it('两种围栏剥离语义各自独立(锚定整段剥 vs 只取首个块)', () => {
    expect(stripAnchoredCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}')
    // 非整段包裹 → 不剥(交给大括号候选),字符串里的 ``` 不动
    expect(stripAnchoredCodeFence('说明 ```json {"a":1}```')).toBe('说明 ```json {"a":1}```')
    expect(extractFirstCodeFence('说明\n```json\n{"a":1}\n```\n尾部')).toBe('{"a":1}')
    expect(extractFirstCodeFence('无围栏 {"a":2}')).toBe('无围栏 {"a":2}')
  })
})

describe('prompt-shared — 三档口径公共件', () => {
  it('口径归一:非法/脏值一律回落 normal(防脏配置让批改行为漂移)', () => {
    expect(normalizeGradingMode('strict')).toBe('strict')
    expect(normalizeGradingMode('lenient')).toBe('lenient')
    expect(normalizeGradingMode('normal')).toBe('normal')
    expect(normalizeGradingMode(undefined)).toBe('normal')
    expect(normalizeGradingMode('STRICT')).toBe('normal')
    expect(normalizeGradingMode(123)).toBe('normal')
  })

  it('口径中文名三档齐全(注入 prompt / 报错文案)', () => {
    expect(gradingModeLabel('strict')).toBe('严格')
    expect(gradingModeLabel('normal')).toBe('正常')
    expect(gradingModeLabel('lenient')).toBe('宽松')
  })

  it('三档都有松紧规则且 normal 为单条基线(新增档位必须补规则)', () => {
    for (const mode of ['strict', 'normal', 'lenient'] as const) {
      expect(MODE_RULES[mode].length).toBeGreaterThan(0)
      for (const rule of MODE_RULES[mode]) expect(rule.trim().length).toBeGreaterThan(0)
    }
    expect(MODE_RULES.normal).toHaveLength(1)
  })

  it('评分点格式化:无评分点返回空串,有则带序号与正负号', () => {
    expect(formatPresetMarks({} as RubricQuestion)).toBe('')
    expect(formatPresetMarks({ presetMarks: [] } as RubricQuestion)).toBe('')
    const q = {
      presetMarks: [
        { points: 2, note: '  步骤   完整 ' },
        { points: -1, note: '单位缺失' },
      ],
    } as RubricQuestion
    expect(formatPresetMarks(q)).toBe(' | 评分点: [0] 步骤 完整 (+2)；[1] 单位缺失 (-1)')
  })

  it('clampUnit 钳到 [0,1];NaN 原样传播(调用方须先校验有限性)', () => {
    expect(clampUnit(-3)).toBe(0)
    expect(clampUnit(0.42)).toBe(0.42)
    expect(clampUnit(9)).toBe(1)
    expect(Number.isNaN(clampUnit(Number.NaN))).toBe(true)
  })
})

describe('llm-message — AssistantMessage 文本与用量抽取', () => {
  const msg = (content: unknown[], usage?: unknown): AssistantMessage =>
    ({ content, usage }) as unknown as AssistantMessage

  it('只拼 text 块,按顺序换行;非文本块忽略', () => {
    expect(
      extractAssistantText(
        msg([
          { type: 'text', text: '第一段' },
          { type: 'image', data: 'x', mimeType: 'image/png' },
          { type: 'text', text: '第二段' },
        ]),
      ),
    ).toBe('第一段\n第二段')
  })

  it('content 缺省/非数组不抛错(模型异常响应兜底)', () => {
    expect(extractAssistantText({} as AssistantMessage)).toBe('')
  })

  it('usage 缺失返回 undefined(不按 0 计成本);cache 0 归一为 undefined', () => {
    expect(extractAssistantResult(msg([{ type: 'text', text: 'x' }])).usage).toBeUndefined()
    expect(
      extractAssistantResult(
        msg([{ type: 'text', text: 'x' }], { input: 10, output: 5, cacheRead: 0, cacheWrite: 7 }),
      ).usage,
    ).toEqual({ input: 10, output: 5, cacheRead: undefined, cacheWrite: 7 })
  })
})
