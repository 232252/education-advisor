// =============================================================
// 改卷认得的图片格式 — 单一来源 (ADR 0026 第 6 条)
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  CONVERTIBLE_IMAGE_EXTENSIONS,
  PAPER_ARCHIVE_EXTENSIONS,
  PAPER_IMAGE_EXTENSIONS,
  PAPER_IMPORT_EXTENSIONS,
  fileExt,
  isConvertibleImageName,
} from '../../src/shared/image-formats'

describe('image-formats — 改卷认得的图片格式', () => {
  it('三类扩展名逐项钉住(选择文件的框与各处白名单都从这三份清单派生)', () => {
    expect([...PAPER_IMAGE_EXTENSIONS]).toEqual(['jpg', 'jpeg', 'png', 'webp', 'bmp'])
    expect([...CONVERTIBLE_IMAGE_EXTENSIONS]).toEqual(['heic', 'heif', 'tif', 'tiff'])
    expect([...PAPER_ARCHIVE_EXTENSIONS]).toEqual(['pdf', 'zip'])
  })

  it('导入清单 = 直接入库的位图 + 要转码的 + 归档, 顺序固定, 没有重复', () => {
    expect([...PAPER_IMPORT_EXTENSIONS]).toEqual([
      'jpg',
      'jpeg',
      'png',
      'webp',
      'bmp',
      'heic',
      'heif',
      'tif',
      'tiff',
      'pdf',
      'zip',
    ])
    expect(new Set(PAPER_IMPORT_EXTENSIONS).size).toBe(PAPER_IMPORT_EXTENSIONS.length)
  })

  it('fileExt: 小写、带点; 两种路径分隔符都认; 没有扩展名回空串', () => {
    expect(fileExt('IMG_0001.HEIC')).toBe('.heic')
    expect(fileExt('C:\\卷子\\期中.TIFF')).toBe('.tiff')
    expect(fileExt('/tmp/scan.tif')).toBe('.tif')
    expect(fileExt('a.b.jpg')).toBe('.jpg')
    expect(fileExt('README')).toBe('')
    expect(fileExt('.gitignore')).toBe('')
    expect(fileExt('卷子.')).toBe('.')
    // 目录名里带点、文件自己没有扩展名: 不把目录名里的点当成扩展名 (两种分隔符都一样)
    expect(fileExt('C:\\卷子.2026\\README')).toBe('')
    expect(fileExt('/tmp/scan.v2/README')).toBe('')
  })

  it('isConvertibleImageName: 只有 HEIC / HEIF / TIFF 四种扩展名要转码', () => {
    for (const name of ['a.heic', 'B.HEIF', 'c.tif', 'd.Tiff', 'e.tiff']) {
      expect(isConvertibleImageName(name)).toBe(true)
    }
    for (const name of ['a.jpg', 'a.png', 'a.pdf', 'a.zip', 'a.heic.jpg', 'a', 'a.heicx']) {
      expect(isConvertibleImageName(name)).toBe(false)
    }
  })
})
