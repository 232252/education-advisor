// =============================================================
// grading/transcode/tiff-structure — TIFF 的目录链与每一页的数据是不是都在文件里 (ADR 0026 第 4 条)
//
// 没拷完整的扫描件 (传输中断、只拷了一半) 解码库不报错:
//   - 目录排在那页数据后面的 (libtiff / Pillow 多数这么写): 后面的目录整个没了, 它只看得到前面的页, 悄悄少页;
//   - 目录在数据前面的: 缺的那段被补成空白交出来 (failOn: 'truncated' 也拦不住, 夹具实测都是「成功」)。
// 少页的卷面会被 AI 照常批, 所以转码前自己查一遍。只读结构、不碰像素; 纯函数、零依赖。
// 看不懂的一律当「没问题」放过去 (交给解码库报它自己的错), 只在确定有内容落在文件外面时报。
// =============================================================

/** 这份文件有内容落在文件外面 */
class Outside extends Error {}

const BYTE = 2
const LONG = 4
/** StripOffsets / StripByteCounts 与 TileOffsets / TileByteCounts: 数据在哪 + 有多长 */
const DATA_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [273, 279],
  [324, 325],
]
/** JPEGTables: 条目自己就是「个数 = 字节数, 值 = 位置」 */
const JPEG_TABLES = 347
/** 目录链最多走这么多: 再多就是成环或者坏文件, 不是「没拷全」 */
const MAX_DIRECTORIES = 4096

interface Directory {
  at: number
  count: number
  /** 下一个目录的偏移; 0 表示这是最后一个 */
  next: number
}

function readDirectory(view: DataView, at: number, littleEndian: boolean): Directory | null {
  const end = view.byteLength
  if (at < 8 || at + 2 > end) return null
  const count = view.getUint16(at, littleEndian)
  const nextField = at + 2 + count * 12
  if (nextField + 4 > end) return null
  return { at, count, next: view.getUint32(nextField, littleEndian) }
}

function entryAt(view: DataView, directory: Directory, tag: number, littleEndian: boolean): number {
  for (let i = 0; i < directory.count; i++) {
    const at = directory.at + 2 + i * 12
    if (view.getUint16(at, littleEndian) === tag) return at
  }
  return -1
}

/**
 * 一个条目里的那一串整数 (SHORT / LONG)。4 字节以内直接写在条目里, 更长的存在别处。
 * 认不出的类型回 null (不查); 那串整数自己落在文件外面算「不完整」。
 */
function numbersOf(
  view: DataView,
  directory: Directory,
  tag: number,
  littleEndian: boolean,
): number[] | null {
  const at = entryAt(view, directory, tag, littleEndian)
  if (at < 0) return null
  const type = view.getUint16(at + 2, littleEndian)
  const count = view.getUint32(at + 4, littleEndian)
  const width = type === 3 ? BYTE : type === 4 ? LONG : 0
  if (width === 0) return null
  const total = width * count
  const base = total <= 4 ? at + 8 : view.getUint32(at + 8, littleEndian)
  if (base + total > view.byteLength) throw new Outside()
  const values = new Array<number>(count)
  for (let i = 0; i < count; i++) {
    values[i] =
      width === BYTE
        ? view.getUint16(base + i * BYTE, littleEndian)
        : view.getUint32(base + i * LONG, littleEndian)
  }
  return values
}

function checkPageData(view: DataView, directory: Directory, littleEndian: boolean): void {
  const end = view.byteLength
  for (const [offsetsTag, countsTag] of DATA_PAIRS) {
    const offsets = numbersOf(view, directory, offsetsTag, littleEndian)
    const counts = numbersOf(view, directory, countsTag, littleEndian)
    // 两个条目的个数对不上、类型不认识: 这一份不查
    if (!offsets || !counts || offsets.length !== counts.length) continue
    for (let i = 0; i < offsets.length; i++) {
      // 长度是 0 的 (稀疏 TIFF 里没写的那一块) 不算
      if (counts[i] > 0 && offsets[i] + counts[i] > end) throw new Outside()
    }
  }
  const tablesAt = entryAt(view, directory, JPEG_TABLES, littleEndian)
  if (tablesAt >= 0) {
    const bytes = view.getUint32(tablesAt + 4, littleEndian)
    if (bytes > 4 && view.getUint32(tablesAt + 8, littleEndian) + bytes > end) throw new Outside()
  }
}

function walk(view: DataView, littleEndian: boolean): void {
  let at = view.getUint32(4, littleEndian)
  for (let seen = 0; at !== 0; seen++) {
    if (seen >= MAX_DIRECTORIES) return
    const directory = readDirectory(view, at, littleEndian)
    if (!directory) {
      // 第一个目录就读不了: 是整个文件坏, 不是「少了几页」, 交给解码库报
      if (seen === 0) return
      // 前面的目录说这里还有一个, 文件却到这儿断了
      throw new Outside()
    }
    checkPageData(view, directory, littleEndian)
    at = directory.next
  }
}

/**
 * 这份 TIFF 是不是没拷完整: 目录链断在文件里, 或者某一页的数据伸到了文件外面。
 * 只认小端 / 大端的经典 TIFF (42); BigTIFF 与别的变体不查, 回 false。
 */
export function isTiffTruncated(data: Uint8Array): boolean {
  if (data.length < 8) return false
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const littleEndian = data[0] === 0x49 && data[1] === 0x49
  if (!littleEndian && !(data[0] === 0x4d && data[1] === 0x4d)) return false
  if (view.getUint16(2, littleEndian) !== 42) return false
  try {
    walk(view, littleEndian)
    return false
  } catch (error) {
    if (error instanceof Outside) return true
    throw error
  }
}
