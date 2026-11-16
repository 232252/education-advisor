// =============================================================
// batch 76 — PDF 抽图去重不得误删等长不同页(数据丢失)
// 缺陷: dedupeByPrefix 键 = length + 前24字节hex。同一扫描仪 JPEG
// 前24字节(SOI+JFIF APP0 头)完全相同;两页字节数恰好相等(空白页/
// 同模板卷常见)即被去重。损坏 PDF 兜底路径直接返回去重结果,无
// numPages 护栏 → 某生整页静默消失。契约: 等长同头但载荷不同的页都保留。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { extractJpegsFromPdf } from '../../src/main/services/grading/archive-import'

/** 构造等长、前24字节相同(JFIF 头)但载荷不同的假 JPEG */
function fakeJpeg(fill: number, length = 9 * 1024): Buffer {
  const b = Buffer.alloc(length, fill)
  // SOI + APP0 JFIF 头(前24字节固定,模拟同扫描仪产出)
  const header = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  ])
  header.copy(b, 0)
  b[length - 2] = 0xff
  b[length - 1] = 0xd9
  return b
}

function pdfOf(jpegs: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from('%PDF-1.4\n'), ...jpegs, Buffer.from('\n%%EOF')])
}

describe('extractJpegsFromPdf — 去重不误删等长不同页', () => {
  it('两页等长同 JFIF 头但载荷不同 → 都保留', () => {
    const j1 = fakeJpeg(0x11)
    const j2 = fakeJpeg(0x22)
    expect(j1.length).toBe(j2.length)
    expect(j1.subarray(0, 24).equals(j2.subarray(0, 24))).toBe(true)
    const out = extractJpegsFromPdf(pdfOf([j1, j2]))
    expect(out).toHaveLength(2)
  })

  it('完全相同的重复 JPEG 仍去重(回归锚)', () => {
    const j1 = fakeJpeg(0x33)
    const j2 = Buffer.from(j1) // 完全相同
    const out = extractJpegsFromPdf(pdfOf([j1, j2]))
    expect(out).toHaveLength(1)
  })

  it('三页等长同头不同载荷 → 都保留', () => {
    const out = extractJpegsFromPdf(pdfOf([fakeJpeg(0x44), fakeJpeg(0x55), fakeJpeg(0x66)]))
    expect(out).toHaveLength(3)
  })
})