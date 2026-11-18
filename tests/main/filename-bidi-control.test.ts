// =============================================================
// batch 101 — 文件名清洗漏 bidi 控制符(双端)
// upload.sanitizeUploadFilename 仅剥 \0(C0 其余漏网,Windows 写盘
// 失败);attachment-store.sanitizeFileName 剥 C0 但两端都不剥
// U+202A-202E/U+2066-2069/U+200B-200F 双向/零宽字符 →
// 'evil\u202Egpj.exe' 资源管理器显示为 evil exe.jpg(扩展名伪装)。
// 契约: 双端清洗剥 C0 控制符与 bidi/零宽字符;正常名不变。
// =============================================================

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { sanitizeFileName } = await import(
  '../../src/main/services/channels/runtime/attachment-store'
)
const { sanitizeUploadFilename } = await import('../../src/main/services/webui/upload')

const BIDI = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F]/
const C0 = /[\u0000-\u001f]/

describe('sanitizeUploadFilename — 控制符/bidi', () => {
  it('RLO 扩展名伪装被剥(缺陷形态: 原样保留)', () => {
    const out = sanitizeUploadFilename('evil\u202Egpj.exe')
    expect(BIDI.test(out)).toBe(false)
  })

  it('C0 控制符被剥(缺陷形态: 仅剥 \\0)', () => {
    const out = sanitizeUploadFilename('a\u0001b\u001fc.xlsx')
    expect(C0.test(out)).toBe(false)
  })

  it('零宽字符被剥', () => {
    const out = sanitizeUploadFilename('roster\u200B.xlsx')
    expect(BIDI.test(out)).toBe(false)
  })

  it('正常名不变(回归锚)', () => {
    expect(sanitizeUploadFilename('高一4班.xlsx')).toBe('高一4班.xlsx')
  })
})

describe('attachment sanitizeFileName — bidi', () => {
  it('RLO 扩展名伪装被剥(缺陷形态: C0 已剥但 bidi 漏网)', () => {
    const out = sanitizeFileName('evil\u202Egpj.exe')
    expect(BIDI.test(out)).toBe(false)
  })

  it('零宽字符被剥', () => {
    const out = sanitizeFileName('photo\u200B.jpg')
    expect(BIDI.test(out)).toBe(false)
  })

  it('正常名不变(回归锚)', () => {
    expect(sanitizeFileName('试卷扫描 p1.jpg')).toBe('试卷扫描 p1.jpg')
  })
})
