// batch 134 — attachment-store 截断丢扩展名(webui/upload batch89 同型漏网)
// 超 80 单元直接 truncateUtf16Safe(cleaned,80),长文件名 .xlsx 被砍掉;
// 下游 read_excel/批改按扩展名分派失败。upload.ts 已修"截断只作用主名、
// 保留扩展名",此处未同步。

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

import { sanitizeFileName } from '../../src/main/services/channels/runtime/attachment-store'

describe('sanitizeFileName — 截断保留扩展名', () => {
  it('超长名保留 .xlsx(缺陷形态: 扩展名被砍)', () => {
    const out = sanitizeFileName('a'.repeat(90) + '.xlsx')
    expect(out.endsWith('.xlsx')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(80)
  })

  it('超长中文名保留 .pdf', () => {
    const out = sanitizeFileName('名'.repeat(90) + '.pdf')
    expect(out.endsWith('.pdf')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(80)
  })

  it('截断后不引入尾点(一致性 batch125)', () => {
    const out = sanitizeFileName('b'.repeat(79) + '. ' + 'x'.repeat(30))
    expect(out.endsWith('.')).toBe(false)
    expect(/\s$/.test(out)).toBe(false)
  })

  it('短名照常(回归锚)', () => {
    expect(sanitizeFileName('名册.xlsx')).toBe('名册.xlsx')
  })

  it('非法字符清洗照常(回归锚)', () => {
    expect(sanitizeFileName('a/b\\c.xlsx')).toBe('a_b_c.xlsx')
  })

  it('空名兜底(回归锚)', () => {
    expect(sanitizeFileName('')).toBe('file')
    expect(sanitizeFileName('..')).toBe('file')
  })
})