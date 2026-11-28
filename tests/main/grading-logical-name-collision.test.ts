// =============================================================
// batch 62 — 同名 PDF 跨批拆页逻辑名碰撞 → 续页归组串卷
// batch59 隔离了物理路径(每批子目录),但顶层 PDF 分支的 name 仍是
// `${stripExt(base)}-pN.jpg` 不含批次标识: 两批各含同名"合并卷.pdf"
// → 两批 p1 逻辑名相同。identify-papers 续页兜底按 base::page 建
// pageOwners,后批同名页覆盖前批页主 → A 生的空白续页并入 B 生卷,
// 按错卷批改(数据完整性)。
// 契约: 多批展开后各批拆页逻辑名互不相同(同批内页号仍连续可链)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  openPdf: vi.fn(),
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return path.join(fileTmpDir(), 'ea-logical-name-userdata')
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))

vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

vi.mock('../../src/main/services/grading/pdf-rasterize', () => ({
  openPdf: mocks.openPdf,
}))

import {
  expandImportBatches,
  withTempDir,
} from '../../src/main/services/grading/archive-import'
import { parsePageKey } from '../../src/main/services/grading/identify-papers'

/** 含单个内嵌 JPEG 的假 PDF(走 extractJpegsFromPdf 兜底直通,确定性) */
function fakeScannedPdf(fill: number): Buffer {
  const jpeg = Buffer.alloc(9 * 1024, fill)
  jpeg[0] = 0xff
  jpeg[1] = 0xd8
  jpeg[2] = 0xff
  jpeg[jpeg.length - 2] = 0xff
  jpeg[jpeg.length - 1] = 0xd9
  return Buffer.concat([Buffer.from('%PDF-1.4\n'), jpeg, Buffer.from('\n%%EOF')])
}

describe('expandImportBatches — 跨批拆页逻辑名唯一', () => {
  it('两批同名 PDF 的拆页 name 不碰撞(续页归组不串卷)', async () => {
    mocks.openPdf.mockRejectedValue(new Error('fake pdf'))
    const dir = await fsp.mkdtemp(path.join(fileTmpDir(), 'ea-logical-name-'))
    try {
      const pdfA = path.join(dir, 'a', '合并卷.pdf')
      const pdfB = path.join(dir, 'b', '合并卷.pdf')
      await fsp.mkdir(path.dirname(pdfA), { recursive: true })
      await fsp.mkdir(path.dirname(pdfB), { recursive: true })
      await fsp.writeFile(pdfA, fakeScannedPdf(1))
      await fsp.writeFile(pdfB, fakeScannedPdf(2))

      await withTempDir(async (tmpDir) => {
        const expanded = await expandImportBatches(
          [{ files: [{ path: pdfA }] }, { files: [{ path: pdfB }] }],
          tmpDir,
        )
        expect(expanded.length).toBe(2)
        const nameA = expanded[0].files[0].name ?? ''
        const nameB = expanded[1].files[0].name ?? ''
        // 逻辑名必须不同 — 否则 pageOwners 的 base::page 键碰撞
        expect(nameA).not.toBe(nameB)
        const keyA = parsePageKey(nameA)
        const keyB = parsePageKey(nameB)
        expect(keyA).not.toBeNull()
        expect(keyB).not.toBeNull()
        expect(`${keyA?.base}::${keyA?.page}`).not.toBe(`${keyB?.base}::${keyB?.page}`)
      })
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  it('单批多页 PDF 拆页逻辑名保持同源连续(续页链不受影响)', async () => {
    mocks.openPdf.mockRejectedValue(new Error('fake pdf'))
    const dir = await fsp.mkdtemp(path.join(fileTmpDir(), 'ea-logical-name2-'))
    try {
      // 两页: 两个不同填充的 JPEG 段
      const j1 = Buffer.alloc(9 * 1024, 1)
      j1[0] = 0xff
      j1[1] = 0xd8
      j1[2] = 0xff
      j1[j1.length - 2] = 0xff
      j1[j1.length - 1] = 0xd9
      const j2 = Buffer.alloc(9 * 1024, 2)
      j2[0] = 0xff
      j2[1] = 0xd8
      j2[2] = 0xff
      j2[j2.length - 2] = 0xff
      j2[j2.length - 1] = 0xd9
      const pdf = path.join(dir, '多页.pdf')
      await fsp.writeFile(pdf, Buffer.concat([Buffer.from('%PDF-1.4\n'), j1, j2, Buffer.from('\n%%EOF')]))

      await withTempDir(async (tmpDir) => {
        const expanded = await expandImportBatches([{ files: [{ path: pdf }] }], tmpDir)
        expect(expanded.length).toBe(2)
        const k1 = parsePageKey(expanded[0].files[0].name ?? '')
        const k2 = parsePageKey(expanded[1].files[0].name ?? '')
        expect(k1?.base).toBe(k2?.base)
        expect(k2?.page).toBe((k1?.page ?? 0) + 1)
      })
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })
})