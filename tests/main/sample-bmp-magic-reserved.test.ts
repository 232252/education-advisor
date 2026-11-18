// =============================================================
// batch 106 — BMP 魔数仅 2 字节误判
// "BM"开头文本/CSV 被判 image/bmp,前置门拒"不是文本/表格",
// 魔数重试解码失败 → 整包摄取失败。BMP 头 6-9 字节为保留字须 0。
// 契约: BM+非零保留字不判 bmp;真 BMP(保留字 0)仍判 bmp。
// =============================================================

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { sniffImageMime } = await import('../../src/main/services/grading/sample-ingest')

describe('sniffImageMime — BMP 保留字节', () => {
  it('BM 开头文本不判 bmp(缺陷形态: 2 字节即判)', () => {
    expect(sniffImageMime(Buffer.from('BM班级名单,张三,90\n'))).toBeNull()
    expect(sniffImageMime(Buffer.from('BM1234567890abcdef'))).toBeNull()
  })

  it('真 BMP 头(保留字 0)仍判 bmp(回归锚)', () => {
    const header = Buffer.alloc(54)
    header[0] = 0x42
    header[1] = 0x4d
    // 6-9 保留字默认 0
    header.writeUInt32LE(54, 10) // bfOffBits
    expect(sniffImageMime(header)).toBe('image/bmp')
  })

  it('既有 BM+00 00 短样本兼容(回归锚)', () => {
    expect(sniffImageMime(Buffer.from([0x42, 0x4d, 0x00, 0x00]))).toBe('image/bmp')
  })

  it('其他格式不受影响(回归锚)', () => {
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff]))).toBe('image/jpeg')
    expect(sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png')
  })
})
