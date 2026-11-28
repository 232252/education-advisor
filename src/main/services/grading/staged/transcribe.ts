// =============================================================
// grading/staged/transcribe — 参考答案解析 + 客观题转写(纯函数)
//
// 从 staged-pipeline.ts 抽出(batch184):两段都是"文本 → 结构化答案"的纯解析,
// 与批改编排无关;单独成文件后可独立演进而不动编排代码。
// staged-pipeline 仍 re-export 这些名字(既有 import 与测试不用改)。
// =============================================================

import type { RubricQuestion } from '@shared/types'
import { parseJsonObject } from '../../../utils/json-repair'

// ===== 参考答案逐小题解析 =====

/** 作答归一: 判断符号统一 √/×(T/F 单字符按判断口径,参考/学生两侧对称转换);
 * 选项字母大写;空串原样 */
export function normalizeObjectiveValue(raw: string): string {
  const v = raw.trim()
  if (v.length === 0) return ''
  if (['对', '√', 'T', 't', '是', 'true', 'True'].includes(v)) return '√'
  if (['错', '×', 'x', 'X', 'F', 'f', '否', 'false', 'False'].includes(v)) return '×'
  if (/^[A-Ha-h]{1,8}$/.test(v)) return v.toUpperCase() // 单选字母 / 多选字母组
  return v // 无法归一的原文(比对时大概率判错,由复读复验兜底)
}

const TRUE_FALSE_SEQ_RE = /^[√×对错TFtf]+$/
const LETTER_SEQ_RE = /^[A-Ha-h]+$/

/**
 * 从题名推导期望小题数: 「共 N 小题」直接取 N;否则「每小题 X 分」按
 * round(满分/X) 推导。推导不出返回 undefined(调用方按单参口径放行兜底,
 * 不因正则误读把可判分的题回落模型)。
 */
export function expectedSubCountOf(
  q: Pick<RubricQuestion, 'title' | 'fullMark'>,
): number | undefined {
  const countMatch = q.title.match(/共\s*(\d{1,3})\s*小题/)
  if (countMatch?.[1]) {
    const n = Number(countMatch[1])
    if (Number.isInteger(n) && n > 0 && n <= 200) return n
  }
  const perMatch = q.title.match(/每小题\s*([\d.]+)\s*分/)
  if (perMatch?.[1]) {
    const per = Number(perMatch[1])
    if (Number.isFinite(per) && per > 0 && Number.isFinite(q.fullMark) && q.fullMark > 0) {
      const n = Math.round(q.fullMark / per)
      if (Number.isInteger(n) && n > 0 && n <= 200) return n
    }
  }
  return undefined
}

/**
 * 解析参考答案为「小题号 → 标准作答」:
 * 支持 "BACDA" / "1-5 BACDA 6-10 CCDAB" / "1.B" / "1:B,2:A" / 判断题
 * "√×√" "对错对" "TTFF"。区段与逐题对两轮都跑、合并进同一 Map(混排形态
 * 如 "1.B 2.A 3.C 4.D 5.B 6-10 CCDAB" / "1-5 BACDA 6.B 7.C";长度对不上
 * 的半坏区段跳过不计命中)。裸序列维持兜底地位: 仅当前两形态零命中才尝试。
 * 解析不出或题号冲突 → null(该题回落模型批改)。
 *
 * expectedSubCount(可选,题名可推导时传入): 裸序列仅接受判断符号序列或
 * 长度恰等于期望的字母序列;最终条目数 ≠ 期望 → null——部分解析直接
 * 回落模型批改,不再静默按"缺省=对"改错分。不传时与单参调用完全一致。
 */
export function parseReferenceAnswers(
  ref: string | undefined,
  expectedSubCount?: number,
  diag?: { skippedSegments: number },
): Map<number, string> | null {
  if (typeof ref !== 'string') return null
  const text = ref.replace(/\s+/g, ' ').trim()
  if (text.length === 0 || text.length > 2000) return null
  const expect =
    expectedSubCount !== undefined &&
    Number.isInteger(expectedSubCount) &&
    expectedSubCount > 0 &&
    expectedSubCount <= 200
      ? expectedSubCount
      : undefined
  const out = new Map<number, string>()
  const put = (no: number, value: string): boolean => {
    const v = normalizeObjectiveValue(value)
    if (v.length === 0) return true
    const prev = out.get(no)
    if (prev !== undefined && prev !== v) return false // 题号冲突 → 放弃
    out.set(no, v)
    return true
  }

  // 形态一: 区段 "1-5 BACDA"(每字符一题)
  const segmentRe = /(\d{1,3})\s*[-–—~至]\s*(\d{1,3})\s*[.、:：)）]?\s*([A-Ha-h√×对错TFtf]{2,})/g
  let structuredHits = 0
  // batch63: 长度对不上被跳过的区段数 — 半坏区段(6-10 CCDB)跳过后
  // 剩余 1-5 连续无洞,单靠题号连续性查不出;此计数供无期望值时拦截。
  let skippedSegments = 0
  for (const m of text.matchAll(segmentRe)) {
    const start = Number(m[1])
    const end = Number(m[2])
    const seq = m[3] ?? ''
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) continue
    if (end - start + 1 !== seq.length) {
      skippedSegments++ // 长度对不上 → 形态误匹配/半坏区段
      continue
    }
    structuredHits++
    for (let i = 0; i < seq.length; i++) {
      if (!put(start + i, seq[i])) return null
    }
  }

  // 形态二: 逐题对 "1.B" / "2、A" / "3:√"(值限单字符: 选项/判断符)
  const pairRe = /(\d{1,3})\s*[.、:：)）]?\s*([A-Ha-h√×对错TF])(?![A-Ha-h√×对错TF])/g
  for (const m of text.matchAll(pairRe)) {
    structuredHits++
    if (!put(Number(m[1]), m[2])) return null
  }

  // 形态三: 裸序列 "BACDA" / "√×√×" / "TTFF"(前两形态零命中才尝试)
  if (structuredHits === 0) {
    const bare = text.replace(/[\s,，、;；/|.]+/g, '')
    const acceptable =
      expect !== undefined
        ? TRUE_FALSE_SEQ_RE.test(bare) || bare.length === expect
        : LETTER_SEQ_RE.test(bare) || TRUE_FALSE_SEQ_RE.test(bare)
    if (acceptable) {
      for (let i = 0; i < bare.length && i < 200; i++) {
        if (!put(i + 1, bare[i])) return null
      }
    }
  }
  if (out.size === 0) return null
  if (expect !== undefined && out.size !== expect) return null
  if (diag) diag.skippedSegments = skippedSegments
  return out
}

// ===== 转写批(客观题只读不判) =====

export interface TranscribedItem {
  no: number
  value: string
  uncertain: boolean
}

export function buildTranscribePrompt(q: RubricQuestion, subCount: number): string {
  return [
    '你是阅卷助手。只认读图中该大题每个小题学生填写的作答，不判分。',
    `大题: ${q.title}(共 ${subCount} 小题)。`,
    '逐小题读出学生选择的选项字母(大写)或判断结果；涂改/未作答也要给出条目。',
    '',
    '输出格式(answers 必须覆盖全部小题号):',
    '{"answers":[{"no":1,"value":"B","uncertain":false}]}',
    '- no: 小题号(数字); value: 选项字母(如 "B")或判断(对/错); 未作答为 ""',
    '- value 原样照抄学生写的,不要替学生纠错',
    '- 字迹不清/涂改难辨时 uncertain: true,并在 value 给最可能的读法',
    '- 只输出上述 JSON，不要 markdown 代码块标记',
  ].join('\n')
}

/** 解析转写输出;answers 支持数组或 {小题号:值} 对象;清洗/归一;解析失败抛错 */
export function parseTranscribeResponse(text: string): TranscribedItem[] {
  const parsed = parseJsonObject(text)
  const rawAnswers = (parsed as { answers?: unknown })?.answers
  const items: TranscribedItem[] = []
  const push = (no: unknown, value: unknown, uncertain: unknown) => {
    // batch104: 小题号类型守卫 — Number(true)=1/Number(['2'])=2 被收为
    // 小题号串题(batch77 只修 score 类型同型漏网)。只认 number 或纯数字
    // 字符串(对象形式键本就是字符串),其余拒收。
    const validNo = typeof no === 'number' || (typeof no === 'string' && /^\d+$/.test(no.trim()))
    if (!validNo) return
    const n = Number(no)
    if (!Number.isInteger(n) || n < 1 || n > 200) return
    const v =
      typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
    items.push({ no: n, value: normalizeObjectiveValue(v), uncertain: uncertain === true })
  }
  if (Array.isArray(rawAnswers)) {
    for (const raw of rawAnswers) {
      if (typeof raw !== 'object' || raw === null) continue
      const o = raw as Record<string, unknown>
      push(o.no, o.value, o.uncertain)
    }
  } else if (typeof rawAnswers === 'object' && rawAnswers !== null) {
    for (const [no, value] of Object.entries(rawAnswers as Record<string, unknown>)) {
      push(no, value, undefined)
    }
  }
  if (items.length === 0) throw new Error('转写输出没有可用的小题作答')
  // 同题号去重(保留最后一个)
  const byNo = new Map(items.map((i) => [i.no, i]))
  return [...byNo.values()].sort((a, b) => a.no - b.no)
}
