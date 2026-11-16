// =============================================================
// batch 70 — sniffSampleKind 不认 OLE2 .xls
// isOle2Magic 已定义却未被 sniff 调用:无扩展名/误标 .bin 的真
// .xls → null → 报"不支持的样卷格式";误标 .txt 时前置门放行 →
// 二进制经 GBK 兜底成乱码喂模型,违背"扩展名误标按魔数纠正"声明。
// 契约: D0CF11E0 头嗅探为 xlsx(与 .xls 正路 extToKind 同归类)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { sniffSampleKind } from '../../src/main/services/grading/sample-ingest'

const OLE2_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

describe('sniffSampleKind — OLE2 .xls 魔数', () => {
  it('D0CF11E0 头识别为 xlsx(不再 null)', () => {
    const buf = Buffer.concat([OLE2_HEADER, Buffer.alloc(64, 0)])
    // 缺陷形态: sniff 只查 %PDF/图片/PK → null
    expect(sniffSampleKind(buf)).toBe('xlsx')
  })

  it('短于 8 字节不误判', () => {
    expect(sniffSampleKind(Buffer.from([0xd0, 0xcf, 0x11]))).toBeNull()
  })

  it('PDF/图片/文本嗅探不回归', () => {
    expect(sniffSampleKind(Buffer.from('%PDF-1.4\n...'))).toBe('pdf')
    expect(sniffSampleKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image')
    expect(sniffSampleKind(Buffer.from('姓名 学号'))).toBeNull()
  })
})