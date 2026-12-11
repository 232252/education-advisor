// =============================================================
// 测试助手: 现拼的最小 TIFF — 4×4 的 8 位灰度、不压缩, 目录在前、数据在后。
// 仓库里的夹具都是 Pillow 写的同一种布局 (一页一块数据、不带 JPEGTables), 这里要什么形状就拼什么形状。
// 只认小端的用法; entryOf 按小端读条目。
// =============================================================

export interface TinyTiffOptions {
  bigEndian?: boolean
  pages?: 1 | 2
  /** 每页的数据分成几块 (大扫描件都是这样: 位置与长度各是一个数组, 排在目录后面) */
  strips?: 1 | 2
  /** 带 JPEGTables (几页共用的 JPEG 表; 这里只放 6 个字节占位, 不给解码器当 JPEG 认) */
  jpegTables?: boolean
}

/** 第一个目录在文件里的位置 (前面是 8 字节的文件头) */
export const FIRST_DIRECTORY = 8
/** 一页的数据有多少字节 (4 行 × 4 字节) */
const PAGE_BYTES = 16

/** 一个目录占多少字节 (不含排在它后面的数组) */
export function directorySize(options: TinyTiffOptions = {}): number {
  return 2 + (9 + (options.jpegTables ? 1 : 0)) * 12 + 4 + (options.strips === 2 ? 16 : 0)
}

export function tinyTiff(options: TinyTiffOptions = {}): Buffer {
  const be = options.bigEndian ?? false
  const pages = options.pages ?? 1
  const strips = options.strips ?? 1
  const size = directorySize(options)
  const dataAt = FIRST_DIRECTORY + pages * size
  const buf = Buffer.alloc(dataAt + pages * PAGE_BYTES + (options.jpegTables ? 6 : 0))
  const put16 = (at: number, value: number): number =>
    be ? buf.writeUInt16BE(value, at) : buf.writeUInt16LE(value, at)
  const put32 = (at: number, value: number): number =>
    be ? buf.writeUInt32BE(value, at) : buf.writeUInt32LE(value, at)
  buf.write(be ? 'MM\0*' : 'II*\0', 0, 'latin1')
  put32(4, FIRST_DIRECTORY)
  for (let page = 0; page < pages; page++) {
    const ifdAt = FIRST_DIRECTORY + page * size
    const pageDataAt = dataAt + page * PAGE_BYTES
    // 分两块时, 位置数组与长度数组各 2 个 LONG, 排在目录后面
    const offsetsArrayAt = ifdAt + 2 + (9 + (options.jpegTables ? 1 : 0)) * 12 + 4
    const countsArrayAt = offsetsArrayAt + 8
    const entries: Array<[number, number, number, number]> = [
      [256, 3, 1, 4], // ImageWidth
      [257, 3, 1, 4], // ImageLength
      [258, 3, 1, 8], // BitsPerSample
      [259, 3, 1, 1], // Compression = 不压缩
      [262, 3, 1, 1], // Photometric = BlackIsZero
      [273, 4, strips, strips === 1 ? pageDataAt : offsetsArrayAt], // StripOffsets
      [277, 3, 1, 1], // SamplesPerPixel
      [278, 3, 1, strips === 1 ? 4 : 2], // RowsPerStrip
      [279, 4, strips, strips === 1 ? PAGE_BYTES : countsArrayAt], // StripByteCounts
    ]
    if (options.jpegTables) entries.push([347, 7, 6, dataAt + pages * PAGE_BYTES])
    put16(ifdAt, entries.length)
    entries.forEach(([tag, type, count, value], i) => {
      const at = ifdAt + 2 + i * 12
      put16(at, tag)
      put16(at + 2, type)
      put32(at + 4, count)
      // SHORT 的值写在值域的前 2 个字节里 (大端时写在前面才是高位), 后 2 个字节留 0; LONG 占满 4 个字节
      if (type === 3) put16(at + 8, value)
      else put32(at + 8, value)
    })
    // 下一个目录: 后面还有页就指向它, 最后一页写 0 (到头了)
    put32(ifdAt + 2 + entries.length * 12, page + 1 < pages ? ifdAt + size : 0)
    if (strips === 2) {
      put32(offsetsArrayAt, pageDataAt)
      put32(offsetsArrayAt + 4, pageDataAt + 8)
      put32(countsArrayAt, 8)
      put32(countsArrayAt + 4, 8)
    }
  }
  return buf
}

/** 某个目录里一个标签的条目从哪儿开始 (条目 = 标签 2 + 类型 2 + 个数 4 + 值 4; 找不到回 -1) */
export function entryOf(buf: Buffer, directoryAt: number, tag: number): number {
  const count = buf.readUInt16LE(directoryAt)
  for (let i = 0; i < count; i++) {
    const at = directoryAt + 2 + i * 12
    if (buf.readUInt16LE(at) === tag) return at
  }
  return -1
}
