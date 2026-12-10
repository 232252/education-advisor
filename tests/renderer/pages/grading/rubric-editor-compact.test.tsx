// =============================================================
// 量规编辑器的窄屏排布 (ADR 0024 第 3 条)
// 紧凑布局下每题是「题目」「题类 + 满分」「参考答案」三行; 桌面仍是「题目 + 题类 + 满分」一行。
// 两种布局下伸缩容器都带 min-w-0 —— 手机上整行向右溢出 (被裁掉约 80 像素) 的根因是
// 伸缩项不肯收缩到内容的最小宽度以下, 而输入框的最小宽度比手机宽。
// jsdom 量不了排布, 这里钉的是结构 (谁和谁同一行) 与类名。
// =============================================================

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RubricQuestion } from '../../../../src/shared/types'

const state = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => state.compact,
}))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFiles: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: {} }),
}))

import { RubricEditor } from '../../../../src/renderer/pages/Grading/components/RubricEditor'

const value = [
  {
    id: 'q-1',
    order: 1,
    title: '一、口算',
    fullMark: 20,
    type: 'subjective',
    referenceAnswer: '全对得满分',
    presetMarks: [{ points: -2, note: '写错进位' }],
  },
] as unknown as RubricQuestion[]

function renderEditor() {
  return render(<RubricEditor value={value} onChange={() => {}} />)
}
const el = <T extends HTMLElement>(getter: () => HTMLElement) => getter() as T
const titleInput = () => el<HTMLInputElement>(() => screen.getByDisplayValue('一、口算'))
const kindSelect = () => el<HTMLSelectElement>(() => screen.getByDisplayValue('主观'))
const markInput = () => el<HTMLInputElement>(() => screen.getByDisplayValue('20'))
const answerBox = () => el<HTMLTextAreaElement>(() => screen.getByDisplayValue('全对得满分'))
const noteInput = () => el<HTMLInputElement>(() => screen.getByDisplayValue('写错进位'))

/** 往上找第一个带 flex-1 的祖先: 每题的内容区 (题目、题类、参考答案都装在它里面) */
function contentOf(element: HTMLElement): HTMLElement {
  let node = element.parentElement
  while (node && !/\bflex-1\b/.test(node.className)) node = node.parentElement
  return node as HTMLElement
}

/** a 在文档顺序上排在 b 前面 */
const precedes = (a: HTMLElement, b: HTMLElement) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

function footerBar() {
  return screen.getByRole('button', { name: '+ 添加题目' }).parentElement?.parentElement as HTMLElement
}

describe('RubricEditor — 桌面布局不变', () => {
  beforeEach(() => {
    state.compact = false
  })

  it('题目、题类、满分在同一行,参考答案在下一行', () => {
    renderEditor()
    const row = titleInput().parentElement
    expect(row).toBe(kindSelect().parentElement)
    expect(row).toBe(markInput().parentElement)
    expect(row?.contains(answerBox())).toBe(false)
    expect(row?.className).toMatch(/\bflex\b/)
    expect(row?.className).toMatch(/\bgap-2\b/)
  })

  it('底部操作横排: 按钮在左、总分在右', () => {
    renderEditor()
    const bar = footerBar()
    expect(bar.className).toMatch(/justify-between/)
    expect(bar.className).not.toMatch(/flex-col/)
    expect(bar.contains(screen.getByText('量规满分: 20'))).toBe(true)
  })
})

describe('RubricEditor — 伸缩容器不再向右溢出', () => {
  it.each([false, true])('紧凑=%s: 每题的内容区与题目输入框都能收缩', (compact) => {
    state.compact = compact
    renderEditor()
    const content = contentOf(titleInput())
    expect(content.className).toMatch(/\bmin-w-0\b/)
    expect(content.contains(kindSelect())).toBe(true)
    expect(content.contains(answerBox())).toBe(true)
    expect(titleInput().className).toMatch(/\bmin-w-0\b/)
  })

  it.each([false, true])('紧凑=%s: 评分点的说明输入框能收缩', (compact) => {
    state.compact = compact
    renderEditor()
    expect(noteInput().className).toMatch(/\bmin-w-0\b/)
  })
})

describe('RubricEditor — 紧凑布局上下堆叠', () => {
  beforeEach(() => {
    state.compact = true
  })

  it('题目独占一行,题类与满分并排在下一行', () => {
    renderEditor()
    const kindRow = kindSelect().parentElement as HTMLElement
    expect(kindRow).toBe(markInput().parentElement)
    // 没有哪一行同时装着题目和题类 / 满分 / 参考答案
    expect(kindRow.contains(titleInput())).toBe(false)
    expect(kindRow.contains(answerBox())).toBe(false)
    expect(kindRow.parentElement).toBe(contentOf(titleInput()))
    // 题目输入框不在伸缩行里, 要自己占满一行
    expect(titleInput().className).toMatch(/\bw-full\b/)
  })

  it('题目、题类行、参考答案从上到下依次排', () => {
    renderEditor()
    expect(precedes(titleInput(), kindSelect())).toBe(true)
    expect(precedes(kindSelect(), answerBox())).toBe(true)
  })

  it('底部操作竖排: 按钮各占一行、总分另起一行', () => {
    renderEditor()
    const bar = footerBar()
    expect(bar.className).toMatch(/flex-col/)
    expect(bar.className).not.toMatch(/justify-between/)
    expect(bar.contains(screen.getByText('量规满分: 20'))).toBe(true)
  })

  // ADR 0015: 紧凑布局下按钮不低于 40 像素。两个「×」不走默认留白, 390 宽的真实窗口里
  // 「移除题目」只有 25 宽; 高度由 ea-btn 兜底, 宽度要自己给 (jsdom 量不了尺寸, 钉的是类名)。
  it('移除题目、移除评分点都不窄于 40 像素', () => {
    renderEditor()
    expect(screen.getByRole('button', { name: '移除题目' }).className).toMatch(/\bmin-w-10\b/)
    expect(screen.getByRole('button', { name: '移除评分点' }).className).toMatch(/\bmin-w-10\b/)
  })
})

describe('RubricEditor — 桌面布局下的移除键不加最小宽度', () => {
  beforeEach(() => {
    state.compact = false
  })

  it('两个「×」的类名不变', () => {
    renderEditor()
    expect(screen.getByRole('button', { name: '移除题目' }).className).not.toMatch(/\bmin-w-10\b/)
    expect(screen.getByRole('button', { name: '移除评分点' }).className).not.toMatch(/\bmin-w-10\b/)
  })
})
