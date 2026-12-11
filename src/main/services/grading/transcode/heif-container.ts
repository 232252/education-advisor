// =============================================================
// grading/transcode/heif-container — 从 HEIC 的字节里读方向相关的两件事 (ADR 0026 第 3 条)
//
// 解码库 (libheif-js) 只应用文件自带的旋转变换属性 (irot / imir), 不看 Exif 方向:
//   iPhone 原图两处都有 → 解码即正, 再按 Exif 转一次就转回横的;
//   系统工具转出来的有的只有 Exif 方向 → 解码出来是横的, 要自己转。
// libheif-js 的公开接口只有「解出像素」, 不给元数据, 所以这里自己读容器 (只读 meta, 不碰图像数据)。
// 纯函数、零依赖; 读不懂一律回 null, 绝不抛错——一张坏图不该让导入崩掉。
// 夹具与格式事实见 tests/fixtures/heic/README.md 与调研文档 4.9 节。
// =============================================================

export interface HeifOrientationInfo {
  /** 主图项的类型四字码 (hvc1 / grid / …); 读不出来回 null */
  primaryType: string | null
  /** 主图项关联了旋转变换属性 (irot / imir): 解码库已经把图转正了 */
  hasTransform: boolean
  /** Exif 项里的 Orientation (1–8); 没有或读不出来回 null */
  exifOrientation: number | null
}

interface BoxInfo {
  type: string
  start: number
  size: number
  /** box 头之后的偏移 (full box 的 version + flags 不跳) */
  body: number
}

/** 容器数据不完整 / 越界——内部用来中止解析, 对外一律变成 null */
class Truncated extends Error {}

const TRANSFORM_PROPERTIES = new Set(['irot', 'imir'])
/** 在 Exif 项开头这么多字节里找 TIFF 头 */
const TIFF_HEADER_SCAN_LIMIT = 64
const MAX_IFD_ENTRIES = 256

function fourcc(buf: Uint8Array, at: number): string {
  return String.fromCharCode(buf[at] ?? 0, buf[at + 1] ?? 0, buf[at + 2] ?? 0, buf[at + 3] ?? 0)
}

function viewOf(buf: Uint8Array): DataView {
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
}

/** 列出一段里的子 box (不递归)。size 为 0 表示一直到最后; 64 位长度也认。 */
function childBoxes(buf: Uint8Array, start: number, end: number): BoxInfo[] {
  const view = viewOf(buf)
  const out: BoxInfo[] = []
  let p = start
  while (p + 8 <= end) {
    let size = view.getUint32(p)
    let header = 8
    if (size === 1) {
      if (p + 16 > end) break
      if (view.getUint32(p + 8) !== 0) break
      size = view.getUint32(p + 12)
      header = 16
    } else if (size === 0) {
      size = end - p
    }
    if (size < header || p + size > end) break
    out.push({ type: fourcc(buf, p + 4), start: p, size, body: p + header })
    p += size
  }
  return out
}

/** 顺着一段字节往后读定宽整数; 读过头就抛 Truncated。大端。 */
class Reader {
  pos: number
  private readonly view: DataView
  constructor(
    buf: Uint8Array,
    start: number,
    readonly end: number,
  ) {
    this.pos = start
    this.view = viewOf(buf)
  }
  private need(bytes: number): void {
    if (this.pos + bytes > this.end) throw new Truncated('container data truncated')
  }
  u8(): number {
    this.need(1)
    return this.view.getUint8(this.pos++)
  }
  u16(): number {
    this.need(2)
    const value = this.view.getUint16(this.pos)
    this.pos += 2
    return value
  }
  u24(): number {
    this.need(3)
    const value = (this.view.getUint16(this.pos) << 8) | this.view.getUint8(this.pos + 2)
    this.pos += 3
    return value
  }
  u32(): number {
    this.need(4)
    const value = this.view.getUint32(this.pos)
    this.pos += 4
    return value
  }
  /** 按字节数读无符号整数 (iloc 里各个字段的宽度是 0 / 2 / 4 / 8 不等) */
  uint(bytes: number): number {
    this.need(bytes)
    let value = 0
    for (let i = 0; i < bytes; i++) {
      // 超过 Number 安全范围的偏移没有意义 (文件没那么大), 高位丢掉不影响判定
      value = value * 256 + this.view.getUint8(this.pos + i)
    }
    this.pos += bytes
    return value
  }
  skip(bytes: number): void {
    this.need(bytes)
    this.pos += bytes
  }
}

function readPrimaryItemId(buf: Uint8Array, box: BoxInfo): number {
  const r = new Reader(buf, box.body, box.start + box.size)
  const version = r.u8()
  r.skip(3)
  return version === 0 ? r.u16() : r.u32()
}

/** iinf 里的项: id -> 类型。版本 0 / 1 的 infe 没有 item_type, 这种老文件读不出 Exif 项, 跳过。 */
function readItemTypes(buf: Uint8Array, box: BoxInfo): Map<number, string> {
  const items = new Map<number, string>()
  const r = new Reader(buf, box.body, box.start + box.size)
  const version = r.u8()
  r.skip(3)
  r.skip(version === 0 ? 2 : 4) // entry_count
  for (const entry of childBoxes(buf, r.pos, r.end)) {
    if (entry.type !== 'infe') continue
    const er = new Reader(buf, entry.body, entry.start + entry.size)
    const infeVersion = er.u8()
    er.skip(3)
    if (infeVersion < 2) continue
    const id = infeVersion === 3 ? er.u32() : er.u16()
    er.skip(2) // protection_index
    if (er.pos + 4 > er.end) continue
    items.set(id, fourcc(buf, er.pos))
  }
  return items
}

/** 引用关系 (iref): 谁描述谁 */
function readReferences(
  buf: Uint8Array,
  box: BoxInfo,
): Array<{ type: string; from: number; to: number[] }> {
  const refs: Array<{ type: string; from: number; to: number[] }> = []
  const r = new Reader(buf, box.body, box.start + box.size)
  const version = r.u8()
  r.skip(3)
  for (const ref of childBoxes(buf, r.pos, r.end)) {
    const rr = new Reader(buf, ref.body, ref.start + ref.size)
    const from = version === 0 ? rr.u16() : rr.u32()
    const count = rr.u16()
    const to: number[] = []
    for (let i = 0; i < count; i++) to.push(version === 0 ? rr.u16() : rr.u32())
    refs.push({ type: ref.type, from, to })
  }
  return refs
}

function readProperties(
  buf: Uint8Array,
  box: BoxInfo,
): { propertyTypes: string[]; associations: Map<number, number[]> } {
  const propertyTypes: string[] = []
  const associations = new Map<number, number[]>()
  for (const kid of childBoxes(buf, box.body, box.start + box.size)) {
    if (kid.type === 'ipco') {
      for (const prop of childBoxes(buf, kid.body, kid.start + kid.size))
        propertyTypes.push(prop.type)
    } else if (kid.type === 'ipma') {
      const r = new Reader(buf, kid.body, kid.start + kid.size)
      r.u8()
      const flags = r.u24()
      const entryCount = r.u32()
      const wideIds = (flags & 1) !== 0
      const wideAssociations = (flags & 2) !== 0
      for (let i = 0; i < entryCount; i++) {
        const id = wideIds ? r.u32() : r.u16()
        const count = r.u8()
        const list: number[] = []
        for (let j = 0; j < count; j++) {
          // 最高位是 essential 标记, 其余才是属性序号 (从 1 起)
          list.push(wideAssociations ? r.u16() & 0x7fff : r.u8() & 0x7f)
        }
        associations.set(id, list)
      }
    }
  }
  return { propertyTypes, associations }
}

interface Extent {
  construction: number
  offset: number
  length: number
}

/**
 * 读 iloc: 每个项的数据在文件的什么位置。
 * 项的开头带不带 2 字节的 data_reference_index, 新旧两版标准写法不一样——libheif 与 iOS 写的文件
 * 各版本都带着它 (恒为 0), 新标准的写法不带。两种布局各试一遍, 只认「正好把 box 读完」的那一种。
 * 读不出来回 null。
 */
function readItemExtents(
  buf: Uint8Array,
  box: BoxInfo,
): { extents: Map<number, Extent[]>; idatDataStart: number } | null {
  for (const hasDataReferenceIndex of [false, true]) {
    const r = new Reader(buf, box.body, box.start + box.size)
    const extents = new Map<number, Extent[]>()
    try {
      const version = r.u8()
      if (version > 2) return null
      r.skip(3)
      const sizes = r.u8()
      const baseAndIndex = r.u8()
      const baseOffsetSize = baseAndIndex >> 4
      const offsetSize = sizes >> 4
      const lengthSize = sizes & 15
      const indexSize = version >= 1 ? baseAndIndex & 15 : 0
      const itemCount = version < 2 ? r.u16() : r.u32()
      for (let i = 0; i < itemCount; i++) {
        const id = version < 2 ? r.u16() : r.u32()
        let construction = 0
        if (version >= 1) construction = r.u16() & 15 // 12 位保留 + 4 位 construction_method
        if (hasDataReferenceIndex) r.skip(2)
        const baseOffset = r.uint(baseOffsetSize)
        const extentCount = r.u16()
        const list: Extent[] = []
        for (let j = 0; j < extentCount; j++) {
          if (indexSize > 0) r.skip(indexSize)
          const extentOffset = r.uint(offsetSize)
          const extentLength = r.uint(lengthSize)
          list.push({ construction, offset: baseOffset + extentOffset, length: extentLength })
        }
        extents.set(id, list)
      }
    } catch (error) {
      if (error instanceof Truncated) continue
      throw error
    }
    if (r.pos !== r.end) continue
    return { extents, idatDataStart: 0 }
  }
  return null
}

/** TIFF 头 (II*\0 或 MM\0*) 起算的 Exif 数据里读 Orientation (0x0112); IFD0 与 Exif 子目录都看。 */
function exifOrientationFromTiff(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null
  const littleEndian = tiff[0] === 0x49 && tiff[1] === 0x49
  const bigEndian = tiff[0] === 0x4d && tiff[1] === 0x4d
  if (!littleEndian && !bigEndian) return null
  const view = viewOf(tiff)
  const u16 = (at: number): number | null => {
    if (at + 2 > tiff.length) return null
    return littleEndian ? view.getUint16(at, true) : view.getUint16(at)
  }
  const u32 = (at: number): number | null => {
    if (at + 4 > tiff.length) return null
    return littleEndian ? view.getUint32(at, true) : view.getUint32(at)
  }
  const firstIfd = u32(4)
  if (firstIfd === null || firstIfd < 8) return null
  const visit = (at: number, depth: number): number | null => {
    const count = u16(at)
    if (count === null || count > MAX_IFD_ENTRIES || depth > 2) return null
    let exifIfd: number | null = null
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + i * 12
      const tag = u16(entry)
      if (tag === 0x0112) return u16(entry + 8)
      if (tag === 0x8769 && exifIfd === null) exifIfd = u32(entry + 8)
    }
    return exifIfd !== null && exifIfd >= 8 ? visit(exifIfd, depth + 1) : null
  }
  return visit(firstIfd, 0)
}

/**
 * 在 Exif 项的数据里找 TIFF 头并读 Orientation。项的开头是 4 字节偏移 + (多数写入器带的) "Exif\0\0" + TIFF;
 * 那个偏移相对哪里, 不同写入器不一样 (pillow-heif 写的是相对偏移字段之后, iOS 写的也是 6),
 * 所以按候选位置逐个认, 再退到在开头几十字节里扫 TIFF 的魔数。只认 1–8 的值。
 */
function exifOrientationFromPayload(payload: Uint8Array): number | null {
  const candidates = new Set<number>()
  if (payload.length >= 8) {
    const declared = viewOf(payload).getUint32(0)
    candidates.add(4 + declared)
    candidates.add(declared)
  }
  candidates.add(10) // 4 字节偏移 + "Exif\0\0"
  candidates.add(4)
  const scanLimit = Math.min(payload.length, TIFF_HEADER_SCAN_LIMIT)
  for (let i = 0; i + 8 <= scanLimit; i++) candidates.add(i)
  for (const at of candidates) {
    if (at < 0 || at + 8 > payload.length) continue
    const value = exifOrientationFromTiff(payload.subarray(at))
    if (value !== null && value >= 1 && value <= 8) return value
  }
  return null
}

/**
 * 从 HEIC 的字节里读方向相关的两件事。容器读不懂回 null——调用方按「没有信息」处理 (不转像素)。
 */
export function readHeifOrientationInfo(data: Uint8Array): HeifOrientationInfo | null {
  try {
    const top = childBoxes(data, 0, data.length)
    if (!top.some((box) => box.type === 'ftyp')) return null
    const meta = top.find((box) => box.type === 'meta')
    if (!meta) return null
    // meta 是 full box: 头 8 字节之后还有 4 字节 version + flags
    const kids = childBoxes(data, meta.body + 4, meta.start + meta.size)
    const find = (type: string): BoxInfo | undefined => kids.find((box) => box.type === type)
    const pitm = find('pitm')
    const iinf = find('iinf')
    const iprp = find('iprp')
    if (!pitm || !iinf || !iprp) return null

    const primaryId = readPrimaryItemId(data, pitm)
    const itemTypes = readItemTypes(data, iinf)
    const { propertyTypes, associations } = readProperties(data, iprp)
    const associated = (associations.get(primaryId) ?? []).map(
      (index) => propertyTypes[index - 1] ?? '',
    )
    const hasTransform = associated.some((type) => TRANSFORM_PROPERTIES.has(type))

    let exifOrientation: number | null = null
    const exifIds = [...itemTypes].filter(([, type]) => type === 'Exif').map(([id]) => id)
    if (exifIds.length > 0) {
      const iref = find('iref')
      const references = iref ? readReferences(data, iref) : []
      // 优先用「描述的是主图」的那个 Exif 项 (iref 里的 cdsc); 都没有就挨个试
      const describing = exifIds.filter((id) =>
        references.some(
          (ref) => ref.type === 'cdsc' && ref.from === id && ref.to.includes(primaryId),
        ),
      )
      const candidates = describing.length > 0 ? describing : exifIds
      const iloc = find('iloc')
      const idat = find('idat')
      if (iloc) {
        const located = readItemExtents(data, iloc)
        if (located) {
          for (const id of candidates) {
            const list = located.extents.get(id)
            if (!list || list.length === 0) continue
            const payload = readItemBytes(data, list, idat?.body ?? 0, data.length)
            if (!payload) continue
            exifOrientation = exifOrientationFromPayload(payload)
            if (exifOrientation !== null) break
          }
        }
      }
    }
    return { primaryType: itemTypes.get(primaryId) ?? null, hasTransform, exifOrientation }
  } catch (error) {
    if (error instanceof Truncated) return null
    throw error
  }
}

/** 按 iloc 的片段读出一个项的数据; 有越界或不认的构造方式就回 null。 */
function readItemBytes(
  data: Uint8Array,
  extents: Extent[],
  idatDataStart: number,
  fileLength: number,
): Uint8Array | null {
  const parts: Uint8Array[] = []
  for (const extent of extents) {
    // construction_method 2 (item offset) 极少见, 不认
    if (extent.construction > 1) return null
    const at = extent.construction === 1 ? idatDataStart + extent.offset : extent.offset
    if (at < 0 || extent.length < 0 || at + extent.length > fileLength) return null
    parts.push(data.subarray(at, at + extent.length))
  }
  if (parts.length === 1) return parts[0]
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    joined.set(part, at)
    at += part.length
  }
  return joined
}
