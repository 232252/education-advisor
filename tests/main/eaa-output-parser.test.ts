// =============================================================
// parseExportFormatsFromHelp — 解析必须反映帮助文本真实内容
// 旧实现第二循环无条件补全静态列表 → 解析永远返回全量,
// "动态探测"形同虚设;探测不到时应返回空,由编排层降级到静态列表。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseExportFormatsFromHelp } from '../../src/main/services/eaa/output-parser'

describe('parseExportFormatsFromHelp', () => {
  it('帮助文本含全部三种格式 → 全部识别', () => {
    const help = '导出格式: csv(默认), jsonl, html'
    expect(parseExportFormatsFromHelp(help)).toEqual(['csv', 'jsonl', 'html'])
  })

  it('帮助文本只提到部分格式 → 只返回真实提到的,不无条件补全', () => {
    const help = 'Export data as CSV. Use --format to choose.'
    expect(parseExportFormatsFromHelp(help)).toEqual(['csv'])
  })

  it('帮助文本不含任何已知格式 → 返回空(交由编排层降级静态列表)', () => {
    expect(parseExportFormatsFromHelp('Usage: eaa export [OPTIONS]')).toEqual([])
    expect(parseExportFormatsFromHelp('')).toEqual([])
  })

  it('词边界: csvfile 不误判为 csv,json 不误判为 jsonl', () => {
    expect(parseExportFormatsFromHelp('writes csvfile output')).toEqual([])
    expect(parseExportFormatsFromHelp('json output only')).toEqual([])
  })

  it('大小写不敏感(回归锚)', () => {
    expect(parseExportFormatsFromHelp('Formats: CSV, JSONL, HTML')).toEqual(['csv', 'jsonl', 'html'])
  })
})
