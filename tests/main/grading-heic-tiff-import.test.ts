// =============================================================
// HEIC / TIFF 导入 — 在批次展开这一步转成 JPEG (ADR 0026 第 1、5、7 条)
// 缺陷形态: 顶层的 HEIC / TIFF 被「不支持的文件类型」挡住; zip 里的被悄悄跳过。
// 契约: 顶层与 zip 里的 HEIC / TIFF 都转成 JPEG 页 (多页 TIFF 的各页进同一份卷);
// 落盘的是 .jpg、逻辑名的扩展名跟着变, 登记的 MIME 是 image/jpeg; 解不开的报带文件名的中文错误;
// 超过 25MB 的不去解、先拦下; 整次导入失败时已经拷进去的收回。
// 夹具是自制小图: tests/fixtures/heic、tests/fixtures/tiff。
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { withBuiltHeicWorker } from './helpers/heic-worker-build'
import { tempDir } from './helpers/temp-dir'
import { buildZip } from './helpers/zip-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/grading/image-transcode', async (importOriginal) =>
  withBuiltHeicWorker(await importOriginal()),
)

import type { GradingTask } from '../../src/shared/types'
import { expandImportBatches, withTempDir } from '../../src/main/services/grading/archive-import'
import { createPaperIntake } from '../../src/main/services/grading/paper-intake'

const fixtureBytes = (folder: 'heic' | 'tiff', name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', folder, name))

async function jpegSize(file: string): Promise<[number, number]> {
  const meta = await sharp(await fsp.readFile(file)).metadata()
  expect(meta.format, file).toBe('jpeg')
  return [meta.width ?? 0, meta.height ?? 0]
}

describe('expandImportBatches — HEIC / TIFF 转成 JPEG', () => {
  let src: string
  let heic: string
  let tiff: string
  let png: string
  let broken: string
  beforeAll(async () => {
    src = tempDir('ea-heic-import-', { scope: 'file' })
    heic = path.join(src, 'IMG_5878.HEIC')
    tiff = path.join(src, '扫描件.tif')
    png = path.join(src, '第一页.png')
    broken = path.join(src, '坏文件.heic')
    await fsp.writeFile(heic, fixtureBytes('heic', 'quadrant.heic'))
    await fsp.writeFile(tiff, fixtureBytes('tiff', 'multipage-sized.tif'))
    await fsp.writeFile(
      png,
      await sharp({ create: { width: 20, height: 10, channels: 3, background: '#333' } })
        .png()
        .toBuffer(),
    )
    await fsp.writeFile(broken, 'this is not an image at all')
  })

  it('顶层的 HEIC: 转成一张 JPEG, 名字的扩展名跟着变', async () => {
    await withTempDir(async (tmpDir) => {
      const expanded = await expandImportBatches([{ files: [{ path: heic, name: 'IMG_5878.HEIC' }] }], tmpDir)
      expect(expanded).toHaveLength(1)
      expect(expanded[0].files).toHaveLength(1)
      const [file] = expanded[0].files
      expect(file.name).toBe('IMG_5878.jpg')
      expect(path.extname(file.path)).toBe('.jpg')
      expect(file.path.startsWith(tmpDir)).toBe(true)
      expect(await jpegSize(file.path)).toEqual([64, 96])
    })
  })

  it('逻辑名不带扩展名 (调用方只给了个名字): 按文件路径上的扩展名选解码器, 解不开时报的还是那个名字', async () => {
    await withTempDir(async (tmpDir) => {
      const expanded = await expandImportBatches([{ files: [{ path: tiff, name: '扫描件' }] }], tmpDir)
      expect(expanded[0].files.map((file) => file.name)).toEqual(['扫描件-p1.jpg', '扫描件-p2.jpg', '扫描件-p3.jpg'])
      await expect(
        expandImportBatches([{ files: [{ path: broken, name: '坏照片' }] }], tmpDir),
      ).rejects.toThrow(/^坏照片：这张 HEIC 解不开/)
    })
  })

  it('多页 TIFF: 每页一张, 都进同一份卷, 按页码起名', async () => {
    await withTempDir(async (tmpDir) => {
      const expanded = await expandImportBatches([{ files: [{ path: tiff, name: '扫描件.TIF' }] }], tmpDir)
      expect(expanded).toHaveLength(1)
      expect(expanded[0].files.map((file) => file.name)).toEqual([
        '扫描件-p1.jpg',
        '扫描件-p2.jpg',
        '扫描件-p3.jpg',
      ])
      const sizes = []
      for (const file of expanded[0].files) sizes.push(await jpegSize(file.path))
      expect(sizes).toEqual([
        [12, 8],
        [10, 14],
        [9, 9],
      ])
    })
  })

  it('和普通图片混在一批: 先后顺序不变, 普通图片原样过', async () => {
    await withTempDir(async (tmpDir) => {
      const expanded = await expandImportBatches(
        [
          {
            files: [
              { path: heic, name: '第一页.HEIC' },
              { path: png, name: '第二页.png' },
              { path: tiff, name: '第三页.tif' },
            ],
          },
        ],
        tmpDir,
      )
      expect(expanded).toHaveLength(1)
      expect(expanded[0].files.map((file) => file.name)).toEqual([
        '第一页.jpg',
        '第二页.png',
        '第三页-p1.jpg',
        '第三页-p2.jpg',
        '第三页-p3.jpg',
      ])
      expect(expanded[0].files[1].path).toBe(png)
    })
  })

  it('两批里各有同名的单页 TIFF: 转出来的页不互相覆盖', async () => {
    await withTempDir(async (tmpDir) => {
      const first = path.join(src, '一批', '同名.tif')
      const second = path.join(src, '二批', '同名.tif')
      await fsp.mkdir(path.dirname(first), { recursive: true })
      await fsp.mkdir(path.dirname(second), { recursive: true })
      // 两份都是单页、名字相同、尺寸不同: 后一份盖掉前一份的话, 前一份的尺寸就变了
      const page = async (width: number, height: number): Promise<Buffer> =>
        sharp({ create: { width, height, channels: 3, background: '#333' } })
          .tiff({ compression: 'lzw' })
          .toBuffer()
      await fsp.writeFile(first, await page(16, 16))
      await fsp.writeFile(second, await page(12, 8))
      const expanded = await expandImportBatches(
        [{ files: [{ path: first }] }, { files: [{ path: second }] }],
        tmpDir,
      )
      expect(expanded.map((batch) => batch.files.map((file) => file.name))).toEqual([
        ['同名.jpg'],
        ['同名.jpg'],
      ])
      expect(await jpegSize(expanded[0].files[0].path)).toEqual([16, 16])
      expect(await jpegSize(expanded[1].files[0].path)).toEqual([12, 8])
    })
  })

  it('zip 里的 HEIC: 不再被跳过, 每个成员转出一张 JPEG; 别的成员照旧跳过', async () => {
    await withTempDir(async (tmpDir) => {
      const zip = path.join(src, '一个班.zip')
      await fsp.writeFile(
        zip,
        buildZip([
          { name: '张三-1.heic', data: fixtureBytes('heic', 'quadrant.heic'), method: 8 },
          { name: '张三-2.heic', data: fixtureBytes('heic', 'quadrant.heic'), method: 8 },
          { name: '说明.txt', data: Buffer.from('ignore me') },
        ]),
      )
      const files = (await expandImportBatches([{ files: [{ path: zip }] }], tmpDir)).flatMap(
        (batch) => batch.files,
      )
      expect(files).toHaveLength(2)
      const names = files.map((file) => path.basename(file.path)).sort()
      // 临时名里带着原来的文件名、不带 .heic (与 jpg 成员同一个起法)
      expect(names[0]).toMatch(/^p\d+-张三-1\.jpg(\.jpg)?$/)
      expect(names[1]).toMatch(/^p\d+-张三-2\.jpg(\.jpg)?$/)
      for (const file of files) expect(await jpegSize(file.path)).toEqual([64, 96])
    })
  })

  it('zip 里的多页 TIFF: 不再被跳过, 三页进同一份卷 (逻辑名与 zip 内 PDF 拆页同一口径)', async () => {
    await withTempDir(async (tmpDir) => {
      const zip = path.join(src, '扫描件.zip')
      await fsp.writeFile(
        zip,
        buildZip([{ name: '卷子.tif', data: fixtureBytes('tiff', 'scan-bitonal-g4.tif') }]),
      )
      const expanded = await expandImportBatches([{ files: [{ path: zip }] }], tmpDir)
      expect(expanded).toHaveLength(1)
      expect(expanded[0].files.map((file) => file.name)).toEqual([
        'b1-卷子-p1.jpg',
        'b1-卷子-p2.jpg',
        'b1-卷子-p3.jpg',
      ])
      expect(await jpegSize(expanded[0].files[2].path)).toEqual([120, 160])
    })
  })

  it('解不开的: 报错带文件名 (取的是逻辑名, 不是临时路径)', async () => {
    await withTempDir(async (tmpDir) => {
      await expect(
        expandImportBatches([{ files: [{ path: broken, name: '坏文件.heic' }] }], tmpDir),
      ).rejects.toThrow(/^坏文件\.heic：这张 HEIC 解不开/)
    })
  })

  it('超过 25MB 的 HEIC: 不去解, 先报大小', async () => {
    await withTempDir(async (tmpDir) => {
      const big = path.join(src, 'big.heic')
      await fsp.writeFile(big, Buffer.alloc(26 * 1024 * 1024))
      await expect(expandImportBatches([{ files: [{ path: big }] }], tmpDir)).rejects.toThrow(
        '文件超过 25MB 上限: big.heic',
      )
    })
  })

  it('不支持的类型: 报错里把新支持的格式也列上', async () => {
    await withTempDir(async (tmpDir) => {
      const txt = path.join(src, 'note.txt')
      await fsp.writeFile(txt, 'x')
      await expect(expandImportBatches([{ files: [{ path: txt }] }], tmpDir)).rejects.toThrow(
        '不支持的文件类型 .txt(支持 jpg/png/webp/bmp/heic/tif/pdf/zip)',
      )
    })
  })
})

describe('importPapers — HEIC / TIFF 导入落库', () => {
  let src: string
  let filesDir: string
  beforeAll(async () => {
    src = tempDir('ea-heic-intake-', { scope: 'file' })
    filesDir = path.join(src, 'files')
  })

  function makeIntake(task: GradingTask) {
    let saved: GradingTask | null = null
    const intake = createPaperIntake({
      getTask: async () => structuredClone(task),
      saveTask: async (_id, next) => {
        saved = next
      },
      withTaskLock: (_id, fn) => fn(),
      taskFilesDir: (id) => path.join(filesDir, id),
    })
    return { intake, saved: () => saved }
  }

  const taskFixture = (): GradingTask =>
    ({
      id: 'grading-1',
      name: '月考',
      status: 'draft',
      rubric: [],
      papers: [],
    }) as unknown as GradingTask

  const storedFiles = async (): Promise<string[]> =>
    (await fsp.readdir(path.join(filesDir, 'grading-1'))).sort()

  it('HEIC 导入: 落盘的是 .jpg、登记的是 image/jpeg、大小是转出来那张的', async () => {
    const heic = path.join(src, 'IMG_5878.HEIC')
    await fsp.writeFile(heic, fixtureBytes('heic', 'quadrant.heic'))
    const { intake, saved } = makeIntake(taskFixture())
    const task = await intake.importPapers('grading-1', [{ files: [{ path: heic, name: 'IMG_5878.HEIC' }] }])
    const [paper] = task.papers
    expect(paper.files).toHaveLength(1)
    const [record] = paper.files
    expect(record.name).toBe('IMG_5878.jpg')
    expect(record.mime).toBe('image/jpeg')
    expect(record.storedName.endsWith('-IMG_5878.jpg')).toBe(true)
    const storedPath = path.join(filesDir, 'grading-1', record.storedName)
    expect(record.bytes).toBe((await fsp.stat(storedPath)).size)
    expect(await jpegSize(storedPath)).toEqual([64, 96])
    expect(saved()?.papers).toHaveLength(1)
  })

  it('多页 TIFF 导入: 一份卷、三页', async () => {
    const tiff = path.join(src, '扫描件.tif')
    await fsp.writeFile(tiff, fixtureBytes('tiff', 'scan-gray-multipage.tif'))
    const { intake } = makeIntake(taskFixture())
    const task = await intake.importPapers('grading-1', [{ files: [{ path: tiff, name: '扫描件.tif' }] }])
    expect(task.papers).toHaveLength(1)
    expect(task.papers[0].files.map((file) => file.name)).toEqual([
      '扫描件-p1.jpg',
      '扫描件-p2.jpg',
      '扫描件-p3.jpg',
    ])
    expect(task.papers[0].files.every((file) => file.mime === 'image/jpeg')).toBe(true)
  })

  it('第二批里有解不开的 HEIC: 整次导入失败, 这次拷进去的都收回', async () => {
    const good = path.join(src, '好的.heic')
    const bad = path.join(src, '坏的.heic')
    await fsp.writeFile(good, fixtureBytes('heic', 'quadrant.heic'))
    await fsp.writeFile(bad, 'not an image')
    const before = await storedFiles()
    const { intake, saved } = makeIntake(taskFixture())
    await expect(
      intake.importPapers('grading-1', [
        { files: [{ path: good, name: '好的.HEIC' }] },
        { files: [{ path: bad, name: '坏的.HEIC' }] },
      ]),
    ).rejects.toThrow('坏的.HEIC：这张 HEIC 解不开')
    expect(await storedFiles()).toEqual(before)
    expect(saved()).toBeNull()
  })
})
