// =============================================================
// HEIC 容器解析 — 读「主图项有没有旋转变换」与 Exif 方向 (ADR 0026 第 3 条)
// 缺陷形态: 解码库只应用文件自带的旋转变换 (irot / imir), 不看 Exif 方向。iPhone 原图两处都有
// (解码即正, 再按 Exif 转一次就转回横的); 系统工具转出来的有的只有 Exif 方向 (解码出来是横的)。
// 契约: hasTransform = 主图项关联了 irot / imir; exifOrientation = Exif 项里的 0x0112 (1–8);
// 容器读不懂回 null (调用方按「没有信息」处理, 不转)。
// 夹具是自制的四色块小图 (tests/fixtures/heic/README.md)。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readHeifOrientationInfo } from '../../src/main/services/grading/transcode/heif-container'

const fixture = (name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/heic', name))

/** 列出一段里的子 box (测试里改容器用, 不依赖被测模块)。 */
function boxes(buf: Buffer, start: number, end: number): Array<{ type: string; start: number; size: number }> {
  const out: Array<{ type: string; start: number; size: number }> = []
  for (let p = start; p + 8 <= end; ) {
    const size = buf.readUInt32BE(p)
    if (size < 8 || p + size > end) break
    out.push({ type: buf.toString('latin1', p + 4, p + 8), start: p, size })
    p += size
  }
  return out
}

/**
 * 把 pillow-heif 那种「带 data_reference_index」的版本 0 iloc 改写成新标准的写法(项里不带那 2 字节)。
 * 省下的字节补进 iinf 的项名, meta 大小不变。只认这批夹具的布局(版本 0、4/4/4、每项一个 extent)。
 */
function dropDataReferenceIndex(source: Buffer): Buffer {
  const meta = boxes(source, 0, source.length).find((b) => b.type === 'meta')
  if (!meta) throw new Error('fixture has no meta')
  const kids = boxes(source, meta.start + 12, meta.start + meta.size)
  const iloc = kids.find((b) => b.type === 'iloc')
  const iinf = kids.find((b) => b.type === 'iinf')
  if (!iloc || !iinf || iloc.start >= iinf.start) throw new Error('fixture has no iloc before iinf')
  const body = iloc.start + 8
  if (source[body] !== 0 || source[body + 4] !== 0x44 || source[body + 5] !== 0x40) {
    throw new Error('fixture iloc is not the expected version 0 / 4-4-4 layout')
  }
  const itemCount = source.readUInt16BE(body + 6)
  const parts: Buffer[] = [source.subarray(iloc.start, body + 8)]
  let p = body + 8
  for (let i = 0; i < itemCount; i++) {
    // 项 = item_ID(2) data_reference_index(2) base_offset(4) extent_count(2) offset(4) length(4)
    if (source.readUInt16BE(p + 8) !== 1) throw new Error('expected exactly one extent per item')
    parts.push(source.subarray(p, p + 2), source.subarray(p + 4, p + 18))
    p += 18
  }
  const newIloc = Buffer.concat(parts)
  newIloc.writeUInt32BE(newIloc.length, 0)
  const saved = iloc.size - newIloc.length
  if (saved !== itemCount * 2) throw new Error(`iloc shrank by ${saved}, expected ${itemCount * 2}`)

  // 在 iinf 的第一条 infe 的项名里补回 saved 字节
  const firstInfe = iinf.start + 8 + 4 + 2
  const infeSize = source.readUInt32BE(firstInfe)
  const version = source[firstInfe + 8]
  const nameAt = firstInfe + 8 + 4 + (version === 3 ? 4 : 2) + 2 + 4
  let nul = nameAt
  while (source[nul] !== 0) nul++
  const grown = Buffer.alloc(infeSize + saved)
  source.copy(grown, 0, firstInfe, nul)
  Buffer.alloc(saved, 0x20).copy(grown, nul - firstInfe)
  source.copy(grown, nul - firstInfe + saved, nul, firstInfe + infeSize)
  grown.writeUInt32BE(grown.length, 0)
  const newIinf = Buffer.concat([
    source.subarray(iinf.start, firstInfe),
    grown,
    source.subarray(firstInfe + infeSize, iinf.start + iinf.size),
  ])
  newIinf.writeUInt32BE(newIinf.length, 0)

  const result = Buffer.concat([
    source.subarray(0, iloc.start),
    newIloc,
    source.subarray(iloc.start + iloc.size, iinf.start),
    newIinf,
    source.subarray(iinf.start + iinf.size),
  ])
  if (result.length !== source.length) throw new Error('length changed')
  return result
}

describe('readHeifOrientationInfo — HEIC 容器里的方向信息', () => {
  it('不带方向信息的图: 没有变换、没有 Exif 方向', () => {
    expect(readHeifOrientationInfo(fixture('quadrant.heic'))).toEqual({
      primaryType: 'hvc1',
      hasTransform: false,
      exifOrientation: null,
    })
  })

  it('iPhone 那种结构 (旋转变换 + Exif 方向两处都有): 八种方向都读得出, 标着有变换', () => {
    for (let orientation = 2; orientation <= 8; orientation++) {
      const info = readHeifOrientationInfo(fixture(`quadrant-exif${orientation}.heic`))
      expect(info, `exif${orientation}`).toMatchObject({ hasTransform: true, exifOrientation: orientation })
    }
  })

  it('只有 Exif 方向的图: 八种方向都读得出, 标着没有变换', () => {
    for (let orientation = 2; orientation <= 8; orientation++) {
      const info = readHeifOrientationInfo(fixture(`quadrant-exifonly${orientation}.heic`))
      expect(info, `exifonly${orientation}`).toMatchObject({ hasTransform: false, exifOrientation: orientation })
    }
  })

  it('iloc 按新标准的写法 (项里不带 data_reference_index) 也读得出 Exif 方向', () => {
    // 对照: 没改写之前读得出; 改写后文件长度不变
    const source = fixture('quadrant-exifonly6.heic')
    const rewritten = dropDataReferenceIndex(source)
    expect(rewritten.length).toBe(source.length)
    expect(rewritten.equals(source)).toBe(false)
    expect(readHeifOrientationInfo(rewritten)).toMatchObject({ hasTransform: false, exifOrientation: 6 })
  })

  it('iloc 是版本 1 (iPhone 那一种: 每项在 item_ID 后面多 2 字节 construction_method) 也读得出', () => {
    // 真实的 iPhone 照片是版本 1, 自己生成的小图都是版本 0 —— 这几份是把 iloc 改写成版本 1 的 (make/make-heic-iloc1.cjs)
    const pairs: Array<[string, string]> = [
      ['quadrant.heic', 'quadrant-iloc1.heic'],
      ['quadrant-exif6.heic', 'quadrant-exif6-iloc1.heic'],
      ['quadrant-exifonly6.heic', 'quadrant-exifonly6-iloc1.heic'],
      ['quadrant-exifonly8.heic', 'quadrant-exifonly8-iloc1.heic'],
    ]
    for (const [version0, version1] of pairs) {
      expect(fixture(version1).equals(fixture(version0)), `${version1} 没改过`).toBe(false)
      expect(readHeifOrientationInfo(fixture(version1)), version1).toEqual(
        readHeifOrientationInfo(fixture(version0)),
      )
    }
    expect(readHeifOrientationInfo(fixture('quadrant-exifonly6-iloc1.heic'))).toMatchObject({
      hasTransform: false,
      exifOrientation: 6,
    })
    expect(readHeifOrientationInfo(fixture('quadrant-exif6-iloc1.heic'))).toMatchObject({
      hasTransform: true,
      exifOrientation: 6,
    })
  })

  it('不是 HEIF 的字节回 null, 不抛错', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)])
    expect(readHeifOrientationInfo(jpeg)).toBeNull()
    expect(readHeifOrientationInfo(Buffer.alloc(0))).toBeNull()
    expect(readHeifOrientationInfo(Buffer.from('hello world, this is not a container at all'))).toBeNull()
    // 只有 ftyp、没有 meta
    const ftypOnly = Buffer.concat([Buffer.from([0, 0, 0, 0x10]), Buffer.from('ftypheic'), Buffer.alloc(8, 0)])
    expect(readHeifOrientationInfo(ftypOnly)).toBeNull()
  })

  it('容器被截断: 不抛错 (回 null 或读不到 Exif), 绝不因为一张坏图让导入崩掉', () => {
    const full = fixture('quadrant-exifonly6.heic')
    for (const cut of [16, 64, 200, 400, 700]) {
      const info = readHeifOrientationInfo(full.subarray(0, cut))
      expect(info === null || info.exifOrientation === null || info.exifOrientation === 6, `cut ${cut}`).toBe(true)
    }
  })

  it('乱改几个字节也不抛错', () => {
    const full = fixture('quadrant-exifonly6.heic')
    let seed = 12345
    for (let round = 0; round < 200; round++) {
      const copy = Buffer.from(full)
      for (let i = 0; i < 6; i++) {
        seed = (seed * 1103515245 + 12345) >>> 0
        copy[seed % copy.length] = seed >>> 24
      }
      expect(() => readHeifOrientationInfo(copy)).not.toThrow()
    }
  })
})

// =============================================================
// 用例里自己拼的 HEIF: 现成的夹具都是 pillow-heif 写的同一种布局, 这几种写法它写不出来。
// 只有 Exif 项是认真的 (主图项是个空壳, 这些文件不给解码库解)。
// =============================================================

const PRIMARY_ID = 1
const EXIF_ID = 2

const u8 = (n: number): Buffer => Buffer.from([n & 255])
const be16 = (n: number): Buffer => {
  const b = Buffer.alloc(2)
  b.writeUInt16BE(n >>> 0)
  return b
}
const be32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n >>> 0)
  return b
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const out = Buffer.alloc(8 + body.length)
  out.writeUInt32BE(out.length, 0)
  out.write(type, 4, 'latin1')
  body.copy(out, 8)
  return out
}

/** 一个 Exif 项的数据: 4 字节跳过 + TIFF 头 + 目录。方向可以直接在第一个目录里, 也可以在 Exif 子目录里。 */
function exifPayload(options: { orientation: number; bigEndian?: boolean; inSubIfd?: boolean }): Buffer {
  const be = options.bigEndian ?? false
  const put16 = (at: number, value: number): void => {
    if (be) buf.writeUInt16BE(value, at)
    else buf.writeUInt16LE(value, at)
  }
  const put32 = (at: number, value: number): void => {
    if (be) buf.writeUInt32BE(value, at)
    else buf.writeUInt32LE(value, at)
  }
  // TIFF 头 8 + 第一个目录 (2 + 12 + 4) + (Exif 子目录 2 + 12 + 4)
  const buf = Buffer.alloc(4 + 8 + 18 + (options.inSubIfd ? 18 : 0))
  const tiff = 4
  buf.write(be ? 'MM\0*' : 'II*\0', tiff, 'latin1')
  put32(tiff + 4, 8) // 第一个目录在 TIFF 头之后
  /** 一个目录: 只有一条; @param value 条目的值 (SHORT 写在值域的前 2 字节, LONG 占满 4 字节) */
  const directory = (at: number, tag: number, type: number, value: number): void => {
    put16(at, 1)
    put16(at + 2, tag)
    put16(at + 4, type)
    put32(at + 6, 1)
    if (type === 3) put16(at + 10, value)
    else put32(at + 10, value)
    put32(at + 14, 0) // 后面没有别的目录
  }
  const first = tiff + 8
  if (options.inSubIfd) {
    directory(first, 0x8769, 4, 8 + 18) // Exif 子目录的位置
    directory(tiff + 8 + 18, 0x0112, 3, options.orientation)
  } else {
    directory(first, 0x0112, 3, options.orientation)
  }
  return buf
}

interface BuiltHeifOptions {
  ilocVersion?: 0 | 1
  /** iloc 的每一项里带那 2 字节 data_reference_index (libheif 与 iOS 写的文件都带) */
  dataReferenceIndex?: boolean
  /** Exif 项的数据放在 idat 里 (construction_method = 1), 不另占 mdat */
  inIdat?: boolean
  /** meta 前面放一个 64 位长度的 free box */
  free64?: boolean
  /** 主图项关联一个旋转变换属性 (irot) */
  transform?: boolean
  /** 属性表里有旋转变换, 但主图项没关联它 (别的项用的) */
  danglingTransform?: boolean
  /** 主图关联旋转变换时把它标成 essential (序号那一个字节的最高位是 1) */
  essentialTransform?: boolean
  /** 不写 iref (没说哪个 Exif 项描述主图) */
  noReference?: boolean
}

/** 一份 HEIF: 一个主图项 (hvc1) + 一个描述它的 Exif 项 (cdsc); Exif 项的数据分 extentCount 段 */
function heifWithExif(exif: Buffer, extentCount: number, options: BuiltHeifOptions): Buffer {
  const version = options.ilocVersion ?? 0
  // 每段的长度 (前面的段多分一个零头)
  const lengths = Array.from({ length: extentCount }, (_, i) => Math.floor(exif.length / extentCount) + (i < exif.length % extentCount ? 1 : 0))
  /** @param dataAt 各段的偏移从哪里起算 (mdat 里的按文件位置, idat 里的从 idat 的数据开头起) */
  const assemble = (dataAt: number): Buffer => {
    const extents: Buffer[] = []
    let at = dataAt
    for (const length of lengths) {
      extents.push(be32(at), be32(length))
      at += length
    }
    const iloc = box(
      'iloc',
      u8(version),
      u8(0),
      u8(0),
      u8(0),
      u8(0x44), // offset 4 字节, length 4 字节
      u8(0), // base_offset 0 字节, index 0 字节
      be16(1), // 一个项
      be16(EXIF_ID),
      ...(version >= 1 ? [be16(options.inIdat ? 1 : 0)] : []), // construction_method
      ...(options.dataReferenceIndex ? [be16(0)] : []),
      be16(extentCount),
      ...extents,
    )
    const properties = [
      box('hvcC', Buffer.alloc(8)),
      ...(options.transform || options.danglingTransform ? [box('irot', u8(0), u8(6))] : []),
    ]
    // 主图关联哪几个: 只关联第一个 (hvcC); transform 时再加上旋转变换
    const associated = properties.slice(0, options.transform ? 2 : 1)
    const meta = box(
      'meta',
      u8(0),
      u8(0),
      u8(0),
      u8(0),
      box('pitm', u8(0), u8(0), u8(0), u8(0), be16(PRIMARY_ID)),
      box(
        'iinf',
        u8(0),
        u8(0),
        u8(0),
        u8(0),
        be16(2),
        box('infe', u8(2), u8(0), u8(0), u8(0), be16(PRIMARY_ID), be16(0), Buffer.from('hvc1'), u8(0)),
        box('infe', u8(2), u8(0), u8(0), u8(0), be16(EXIF_ID), be16(0), Buffer.from('Exif'), u8(0)),
      ),
      ...(options.noReference
        ? []
        : [box('iref', u8(0), u8(0), u8(0), u8(0), box('cdsc', be16(EXIF_ID), be16(1), be16(PRIMARY_ID)))]),
      box(
        'iprp',
        box('ipco', ...properties),
        box(
          'ipma',
          be32(0),
          be32(1),
          be16(PRIMARY_ID),
          u8(associated.length),
          // 最高位是 essential 标记, 其余是属性的序号 (从 1 起)
          ...associated.map((_, index) =>
            u8(index === 0 ? 0x81 : options.essentialTransform ? 0x82 : index + 1),
          ),
        ),
      ),
      iloc,
      ...(options.inIdat ? [box('idat', exif)] : []),
    )
    const ftyp = box('ftyp', Buffer.from('heic'), be32(0), Buffer.from('mif1'))
    const free64 = options.free64
      ? Buffer.concat([be32(1), Buffer.from('free'), be32(0), be32(24), Buffer.alloc(8)])
      : Buffer.alloc(0)
    return Buffer.concat([ftyp, free64, meta, options.inIdat ? Buffer.alloc(0) : box('mdat', exif)])
  }
  if (options.inIdat) return assemble(0)
  // Exif 的数据在 mdat 里、排在最后: 先拼一遍量出 mdat 的数据从哪儿开始, 再把偏移填进去 (长度不变)
  const draft = assemble(0)
  const mdatTypeAt = draft.length - exif.length - 4
  expect(draft.toString('latin1', mdatTypeAt, mdatTypeAt + 4)).toBe('mdat')
  return assemble(mdatTypeAt + 4)
}

describe('readHeifOrientationInfo — 用例里自己拼的 HEIF', () => {
  it('大端的 Exif、方向写在 Exif 子目录里 (0x8769): 照样读得出', () => {
    const plain = heifWithExif(exifPayload({ orientation: 5, bigEndian: true, inSubIfd: true }), 1, {})
    expect(readHeifOrientationInfo(plain)).toEqual({ primaryType: 'hvc1', hasTransform: false, exifOrientation: 5 })
    const turned = heifWithExif(exifPayload({ orientation: 7, bigEndian: true, inSubIfd: true }), 1, {
      transform: true,
    })
    expect(readHeifOrientationInfo(turned)).toEqual({ primaryType: 'hvc1', hasTransform: true, exifOrientation: 7 })
  })

  it('Exif 项的数据分成三段: 拼起来再读 (iloc 版本 0 / 1、带不带 data_reference_index 四种都认)', () => {
    const layouts: Array<[0 | 1, boolean]> = [
      [0, false],
      [0, true],
      [1, false],
      [1, true],
    ]
    for (const [version, withReferenceIndex] of layouts) {
      const file = heifWithExif(exifPayload({ orientation: 6 }), 3, {
        ilocVersion: version,
        dataReferenceIndex: withReferenceIndex,
      })
      expect(readHeifOrientationInfo(file), `iloc 版本 ${version}`).toMatchObject({ exifOrientation: 6 })
    }
  })

  it('Exif 项的数据在 idat 里 (construction_method = 1): 从 idat 的数据起算', () => {
    const file = heifWithExif(exifPayload({ orientation: 8 }), 2, { ilocVersion: 1, inIdat: true })
    expect(readHeifOrientationInfo(file)).toMatchObject({ hasTransform: false, exifOrientation: 8 })
  })

  it('属性表里有旋转变换、但主图项没关联它 (别的项用的): 不算主图有变换; 关联了就算, 标成 essential 也认得出序号', () => {
    const dangling = heifWithExif(exifPayload({ orientation: 6 }), 1, { danglingTransform: true })
    expect(readHeifOrientationInfo(dangling)).toEqual({
      primaryType: 'hvc1',
      hasTransform: false,
      exifOrientation: 6,
    })
    const essential = heifWithExif(exifPayload({ orientation: 6 }), 1, {
      transform: true,
      essentialTransform: true,
    })
    expect(readHeifOrientationInfo(essential)).toEqual({
      primaryType: 'hvc1',
      hasTransform: true,
      exifOrientation: 6,
    })
  })

  it('没写 iref (没说哪个 Exif 项描述主图): 挨个试 Exif 项', () => {
    const file = heifWithExif(exifPayload({ orientation: 4 }), 1, { noReference: true })
    expect(readHeifOrientationInfo(file)).toMatchObject({ exifOrientation: 4 })
  })

  it('meta 前面有一个 64 位长度的 box: 读得过去', () => {
    const file = heifWithExif(exifPayload({ orientation: 3 }), 1, { free64: true })
    expect(readHeifOrientationInfo(file)).toMatchObject({ exifOrientation: 3 })
  })

  it('方向不在 1–8 里的不算数; Exif 里的目录指回自己 (成环) 也读得出个「没有」, 不抛错', () => {
    expect(readHeifOrientationInfo(heifWithExif(exifPayload({ orientation: 9 }), 1, {}))).toMatchObject({
      exifOrientation: null,
    })
    expect(readHeifOrientationInfo(heifWithExif(exifPayload({ orientation: 0 }), 1, {}))).toMatchObject({
      exifOrientation: null,
    })
    const cyclic = exifPayload({ orientation: 4, inSubIfd: true })
    // 第一个目录里那条 0x8769 (Exif 子目录的位置) 改成指向第一个目录自己 (值域在 4 + 8 + 10)
    cyclic.writeUInt32LE(8, 4 + 8 + 10)
    expect(readHeifOrientationInfo(heifWithExif(cyclic, 1, {}))).toMatchObject({ exifOrientation: null })
  })
})
