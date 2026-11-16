// =============================================================
// batch 59 — expandImportBatches 跨批次临时名碰撞 → 扫描件静默替换
// materializePaperBatches 每次调用 seq 归零,expandImportBatches 对
// 多个批次复用同一 tmpDir: 两批各含同名 PDF(如两班各一份"合并卷.pdf")
// → 都写 p1-合并卷-p1.jpg,后批覆盖前批,学生 A 被按学生 B 的卷面批改。
// 契约: 多批展开后各批临时文件字节独立,互不覆盖。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const mocks = vi.hoisted(() => ({
  openPdf: vi.fn(),
}))

vi.mock('../../src/main/services/grading/pdf-rasterize', () => ({
  openPdf: mocks.openPdf,
}))

import {
  expandImportBatches,
  withTempDir,
} from '../../src/main/services/grading/archive-import'

/** 构造含单个内嵌 JPEG 的假 PDF(走 extractJpegsFromPdf 兜底直通路径) */
function fakeScannedPdf(fill: number): Buffer {
  const jpeg = Buffer.alloc(9 * 1024, fill)
  jpeg[0] = 0xff
  jpeg[1] = 0xd8
  jpeg[2] = 0xff
  jpeg[jpeg.length - 2] = 0xff
  jpeg[jpeg.length - 1] = 0xd9
  return Buffer.concat([Buffer.from('%PDF-1.4\n'), jpeg, Buffer.from('\n%%EOF')])
}

describe('expandImportBatches — 跨批次临时名不碰撞', () => {
  it('两批同名 PDF 的展开产物路径与内容均不同(后者不覆盖前者)', async () => {
    // openPdf 恒失败 → 走裸抽内嵌 JPEG 兜底(确定性,不依赖 pdfjs)
    mocks.openPdf.mockRejectedValue(new Error('fake pdf'))
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ea-expand-collision2-'))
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
        const pathA = expanded[0].files[0].path
        const pathB = expanded[1].files[0].path
        expect(pathA).not.toBe(pathB)
        const bufA = await fsp.readFile(pathA)
        const bufB = await fsp.readFile(pathB)
        expect(bufA.every((b) => b === 1 || b === 0xff || b === 0xd8 || b === 0xd9)).toBe(true)
        expect(bufB.every((b) => b === 2 || b === 0xff || b === 0xd8 || b === 0xd9)).toBe(true)
        expect(bufA.equals(bufB)).toBe(false)
      })
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })
})