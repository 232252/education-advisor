// =============================================================
// batch 100 — sanitizeUploadFilename 只剥前导点不剥尾点
// 'a.xlsx.' 原样返回: Windows CreateFile 落盘时剥尾点 → 实际文件名
// 与返回 path 不一致,下游 read_excel/批改按返回路径 ENOENT。
// 契约: 清洗结果不以点结尾;全点名回退 upload.bin;正常名不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import { sanitizeUploadFilename } from '../../src/main/services/webui/upload'

describe('sanitizeUploadFilename — 尾点防呆', () => {
  it('尾点剥除(缺陷形态: a.xlsx. 原样返回)', () => {
    expect(sanitizeUploadFilename('a.xlsx.')).toBe('a.xlsx')
  })

  it('多个尾点与尾随空白剥除', () => {
    expect(sanitizeUploadFilename('report.pdf.. ')).toBe('report.pdf')
  })

  it('前后导点同时剥除', () => {
    expect(sanitizeUploadFilename('.hidden.xlsx.')).toBe('hidden.xlsx')
  })

  it('全点名回退 upload.bin(回归锚)', () => {
    expect(sanitizeUploadFilename('...')).toBe('upload.bin')
  })

  it('正常名不受影响(回归锚)', () => {
    expect(sanitizeUploadFilename('高一4班.xlsx')).toBe('高一4班.xlsx')
    expect(sanitizeUploadFilename('v1.2 roster.csv')).toBe('v1.2 roster.csv')
  })

  it('超长名截断后仍不以点结尾', () => {
    const out = sanitizeUploadFilename(`${'名'.repeat(130)}.`)
    expect(out.endsWith('.')).toBe(false)
    expect([...out].length).toBeLessThanOrEqual(120)
  })
})
