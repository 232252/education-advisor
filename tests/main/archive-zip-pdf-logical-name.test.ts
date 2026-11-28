// =============================================================
// batch 76 — zip 内嵌 PDF 拆页逻辑名须加批次前缀(batch62 遗漏分支)
// batch62 只给顶层 PDF 分支加了 batchTag 前缀,zip 内 PDF 分支的 name
// 仍是裸 basename。两批各含一个 zip、zip 内同名 PDF(两班各一份"合并卷.pdf")
// → 逻辑名都是 p1-合并卷-p1.jpg,identify 续页兜底按 base::page 建页主表,
// 后批覆盖前批 → A 生空白续页并入 B 生卷。契约: 跨批 zip 内 PDF 拆页
// 逻辑名互不相同(同批内页号仍连续可链)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  openPdf: vi.fn(),
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return path.join(fileTmpDir(), 'ea-zip-pdf-userdata')
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../src/main/services/grading/pdf-rasterize', () => ({ openPdf: mocks.openPdf }))

import { expandImportBatches, withTempDir } from '../../src/main/services/grading/archive-import'
import { parsePageKey } from '../../src/main/services/grading/identify-papers'
import { createZip } from '../../src/main/utils/zip'

/** 含单个内嵌 JPEG 的假扫描 PDF(走 extractJpegsFromPdf 兜底直通) */
function fakeScannedPdf(fill: number): Buffer {
  const jpeg = Buffer.alloc(9 * 1024, fill)
  jpeg[0] = 0xff
  jpeg[1] = 0xd8
  jpeg[2] = 0xff
  jpeg[jpeg.length - 2] = 0xff
  jpeg[jpeg.length - 1] = 0xd9
  return Buffer.concat([Buffer.from('%PDF-1.4\n'), jpeg, Buffer.from('\n%%EOF')])
}

describe('expandImportBatches — zip 内 PDF 跨批逻辑名唯一', () => {
  it('两批各含同名 zip 内 PDF 的拆页 name 不碰撞', async () => {
    mocks.openPdf.mockRejectedValue(new Error('fake pdf'))
    const dir = await fsp.mkdtemp(path.join(fileTmpDir(), 'ea-zip-pdf-'))
    try {
      // 两个 zip,各装一份同名"合并卷.pdf"(不同填充)
      const zipA = path.join(dir, 'a', '班级卷.zip')
      const zipB = path.join(dir, 'b', '班级卷.zip')
      await fsp.mkdir(path.dirname(zipA), { recursive: true })
      await fsp.mkdir(path.dirname(zipB), { recursive: true })
      await fsp.writeFile(zipA, createZip([{ name: '合并卷.pdf', data: fakeScannedPdf(1) }]))
      await fsp.writeFile(zipB, createZip([{ name: '合并卷.pdf', data: fakeScannedPdf(2) }]))

      await withTempDir(async (tmpDir) => {
        const expanded = await expandImportBatches(
          [{ files: [{ path: zipA }] }, { files: [{ path: zipB }] }],
          tmpDir,
        )
        expect(expanded.length).toBe(2)
        const nameA = expanded[0].files[0].name ?? ''
        const nameB = expanded[1].files[0].name ?? ''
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

  it('单批 zip 内多页 PDF 拆页逻辑名同源连续(回归锚)', async () => {
    mocks.openPdf.mockRejectedValue(new Error('fake pdf'))
    const dir = await fsp.mkdtemp(path.join(fileTmpDir(), 'ea-zip-pdf2-'))
    try {
      const j1 = fakeScannedPdf(1)
      // 两页 PDF: 两个 JPEG 段
      const jpeg1 = Buffer.alloc(9 * 1024, 1)
      jpeg1[0] = 0xff; jpeg1[1] = 0xd8; jpeg1[2] = 0xff
      jpeg1[jpeg1.length - 2] = 0xff; jpeg1[jpeg1.length - 1] = 0xd9
      const jpeg2 = Buffer.alloc(9 * 1024, 2)
      jpeg2[0] = 0xff; jpeg2[1] = 0xd8; jpeg2[2] = 0xff
      jpeg2[jpeg2.length - 2] = 0xff; jpeg2[jpeg2.length - 1] = 0xd9
      const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), jpeg1, jpeg2, Buffer.from('\n%%EOF')])
      const zip = path.join(dir, '多页.zip')
      await fsp.writeFile(zip, createZip([{ name: '多页.pdf', data: pdf }]))
      void j1

      await withTempDir(async (tmpDir) => {
        const expanded = await expandImportBatches([{ files: [{ path: zip }] }], tmpDir)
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