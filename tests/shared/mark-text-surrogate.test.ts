// =============================================================
// batch 96 — 批语/附件名截断劈裂代理对(打印乱码/文件名损坏)
// clipMarkText slice(0,159) 与 sanitizeFileName slice(0,80)
// 恰劈 emoji 时产生孤立高代理(discord/telegram/feishu 同型已修)。
// 契约: 输出无孤立代理项;长度不超上限。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => 'C:/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { paperMarkOverlays } from '../../src/shared/grading-helpers'
import { sanitizeFileName } from '../../src/main/services/channels/runtime/attachment-store'

const LONE_HIGH = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/
const LONE_LOW = /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('批语截断 — 码点安全', () => {
  it('页边批注恰在 159 单元处劈 emoji 时不留孤立代理', () => {
    // note 拼接 = title + ' ' + scoreText + ' ' + comment
    // '解答题' (3) + ' ' + '3/10' (4) + ' ' = 9 单元;评语前 149 字使
    // emoji 高代理落在 index 158 → slice(0,159) 保留高代理丢弃低代理(劈裂)。
    const comment = `${'评'.repeat(149)}😀结尾`
    const overlays = paperMarkOverlays(
      {
        ai: {
          questions: [
            {
              questionId: 'q1',
              score: 3,
              comment,
              box: { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
            },
          ],
          totalScore: 3,
          model: { provider: 'p', model: 'm' },
          finishedAt: new Date().toISOString(),
        },
      },
      [{ id: 'q1', title: '解答题', type: 'subjective', fullMark: 10, order: 0 }],
    )
    expect(overlays).toHaveLength(1)
    const note = overlays[0].note
    expect(note.length).toBeLessThanOrEqual(160)
    expect(LONE_HIGH.test(note)).toBe(false)
    expect(LONE_LOW.test(note)).toBe(false)
    expect(note.endsWith('…')).toBe(true)
  })
})

describe('附件名截断 — 码点安全', () => {
  it('截断点恰劈 emoji 时不留孤立代理且保留扩展名', () => {
    // batch134: 截断只作用主名、保留 ≤16 单元扩展名(下游 read_excel/批改
    // 按扩展名分派)。原 batch96 整体截断丢扩展名,契约更新为保留 .xlsx。
    // 79 个字母 + emoji + 报告 + .xlsx:主名预算 75,emoji 高代理落在边界
    // 被 truncateUtf16Safe 整对丢弃,扩展名保留。
    const name = `${'a'.repeat(79)}😀报告.xlsx`
    const out = sanitizeFileName(name)
    expect(out.length).toBeLessThanOrEqual(80)
    expect(LONE_HIGH.test(out)).toBe(false)
    expect(LONE_LOW.test(out)).toBe(false)
    expect(out.endsWith('.xlsx')).toBe(true)
  })

  it('无扩展名长名截断仍码点安全(回归锚)', () => {
    // 79 个字母 + emoji(无扩展名):整体截断,emoji 高代理在边界整对丢弃
    const name = `${'a'.repeat(79)}😀`
    const out = sanitizeFileName(name)
    expect(out.length).toBeLessThanOrEqual(80)
    expect(LONE_HIGH.test(out)).toBe(false)
    expect(LONE_LOW.test(out)).toBe(false)
    expect(out).toBe('a'.repeat(79))
  })

  it('短名原样保留(回归锚)', () => {
    expect(sanitizeFileName('成绩表.xlsx')).toBe('成绩表.xlsx')
  })
})