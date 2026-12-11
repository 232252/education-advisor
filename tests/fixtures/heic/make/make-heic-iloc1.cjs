// 生成「iloc 是版本 1」的夹具: 把 quadrant*.heic 的 iloc 改写成 iPhone 那一种布局 ——
// 每项在 item_ID 后面多 2 字节 construction_method, base_offset_size 与 index_size 都是 0、偏移直接写成
// 相对文件开头的绝对位置 (真实 iPhone 照片的 iloc 头是 01 … 44 00, 这里照着写)。
// iloc 因此每项短 2 字节: box 变小后, 后面的内容整体前移, 各项的偏移跟着改, meta 的大小也改。
// 为什么要造: 自己用 pillow-heif 生成的小图 iloc 都是版本 0, 版本 1 只在真实 iPhone 照片里见得到,
// 而真实照片是别人的、不进仓库。没有这份夹具, 解析版本 1 的那段代码在 CI 里一行都没跑过。
// (踩过的坑: 想让 box 大小不变, 把多出来的 2 字节分给 base_offset_size=2 —— libheif 只认 0 / 4 / 8,
//  2 字节的它不解, 整张图解不出来。所以宁可让 box 变小、改偏移。)
// 用法: node make-heic-iloc1.cjs <输出目录>   (输入也从这个目录读)
const fs = require('node:fs')
const path = require('node:path')

const dir = process.argv[2]
if (!dir) throw new Error('用法: node make-heic-iloc1.cjs <输出目录>')

function childBoxes(buf, start, end) {
  const list = []
  let p = start
  while (p + 8 <= end) {
    const size = buf.readUInt32BE(p)
    if (size < 8 || p + size > end) break
    list.push({ type: buf.toString('latin1', p + 4, p + 8), start: p, size, body: p + 8 })
    p += size
  }
  return list
}

function readUint(buf, at, size) {
  let value = 0
  for (let i = 0; i < size; i++) value = value * 256 + buf[at + i]
  return value
}

/** 按原样读出 iloc (两种布局各试一遍, 只认正好读完的) */
function parseIloc(buf, box) {
  for (const withDataReference of [false, true]) {
    let parsed
    try {
      parsed = parseIlocLayout(buf, box.body, box.start + box.size, withDataReference)
    } catch {
      continue // 按这种布局读会越界: 不是这一种
    }
    if (parsed.p !== box.start + box.size) continue
    return { offsetSize: parsed.offsetSize, lengthSize: parsed.lengthSize, items: parsed.items }
  }
  throw new Error('iloc 的布局认不出来')
}

function parseIlocLayout(buf, p, end, withDataReference) {
  const version = buf[p]
  if (version !== 0) throw new Error(`只处理版本 0 的 iloc, 遇到版本 ${version}`)
  const sizes = buf[p + 4]
  const baseAndIndex = buf[p + 5]
  const baseOffsetSize = baseAndIndex >> 4
  const offsetSize = sizes >> 4
  const lengthSize = sizes & 15
  p += 6 // version(1) + flags(3) + sizes(1) + base/index(1)
  const itemCount = buf.readUInt16BE(p)
  p += 2
  const items = []
  for (let i = 0; i < itemCount; i++) {
    const id = buf.readUInt16BE(p)
    p += 2
    if (withDataReference) p += 2
    const baseOffset = readUint(buf, p, baseOffsetSize)
    p += baseOffsetSize
    const extentCount = buf.readUInt16BE(p)
    p += 2
    const extents = []
    for (let j = 0; j < extentCount; j++) {
      const offset = readUint(buf, p, offsetSize)
      const length = readUint(buf, p + offsetSize, lengthSize)
      p += offsetSize + lengthSize
      extents.push({ absolute: baseOffset + offset, length })
    }
    items.push({ id, extents })
  }
  return { p, offsetSize, lengthSize, items }
}

function writeUint(value, size) {
  const out = Buffer.alloc(size)
  for (let i = size - 1; i >= 0; i--) {
    out[i] = value % 256
    value = Math.floor(value / 256)
  }
  if (value !== 0) throw new Error('数太大, 放不进给定的字节数')
  return out
}

/** 版本 1 的 iloc: base_offset_size=0、index_size=0, 偏移写成绝对位置 (先按「还没挪」算, shift 是挪动的量) */
function buildIlocV1(parsed, shift) {
  const parts = []
  parts.push(Buffer.from([1, 0, 0, 0])) // version 1, flags 0
  parts.push(Buffer.from([(parsed.offsetSize << 4) | parsed.lengthSize]))
  parts.push(Buffer.from([0x00])) // base_offset_size 0, index_size 0
  parts.push(writeUint(parsed.items.length, 2))
  for (const item of parsed.items) {
    if (item.extents.length > 0xffff) throw new Error('extent 太多')
    parts.push(writeUint(item.id, 2))
    parts.push(writeUint(0, 2)) // 12 位保留 + construction_method = 0 (偏移相对文件开头)
    parts.push(writeUint(0, 2)) // data_reference_index (按标准每一项都带着, 与版本 0 一样)
    parts.push(writeUint(item.extents.length, 2))
    for (const extent of item.extents) {
      parts.push(writeUint(extent.absolute + shift, parsed.offsetSize))
      parts.push(writeUint(extent.length, parsed.lengthSize))
    }
  }
  const body = Buffer.concat(parts)
  return Buffer.concat([writeUint(8 + body.length, 4), Buffer.from('iloc', 'latin1'), body])
}

const SOURCES = ['quadrant.heic', 'quadrant-exif6.heic', 'quadrant-exifonly6.heic', 'quadrant-exifonly8.heic']
for (const name of SOURCES) {
  const buf = fs.readFileSync(path.join(dir, name))
  const top = childBoxes(buf, 0, buf.length)
  const meta = top.find((box) => box.type === 'meta')
  const mdat = top.find((box) => box.type === 'mdat')
  if (!meta || !mdat || mdat.start < meta.start + meta.size) throw new Error(`${name}: mdat 不在 meta 后面`)
  const iloc = childBoxes(buf, meta.body + 4, meta.start + meta.size).find((box) => box.type === 'iloc')
  if (!iloc) throw new Error(`${name}: 没有 iloc`)
  const ilocEnd = iloc.start + iloc.size
  const parsed = parseIloc(buf, iloc)
  for (const item of parsed.items) {
    for (const extent of item.extents) {
      if (extent.absolute < ilocEnd) throw new Error(`${name}: 有数据在 iloc 前面, 挪不动`)
    }
  }

  // 先按 shift=0 算出新的 iloc 有多长, 再按差值重写一遍 (iloc 每项短 2 字节, 后面的内容整体前移)
  const newLength = buildIlocV1(parsed, 0).length
  const shift = newLength - iloc.size
  const rebuilt = buildIlocV1(parsed, shift)
  if (rebuilt.length !== newLength) throw new Error('长度对不上')

  const head = Buffer.from(buf.subarray(0, iloc.start))
  head.writeUInt32BE(meta.size + shift, meta.start) // meta 装着 iloc, 自己的大小跟着改
  const result = Buffer.concat([head, rebuilt, buf.subarray(ilocEnd)])
  if (result.length !== buf.length + shift) throw new Error('整份文件的长度对不上')
  const outName = name.replace(/\.heic$/, '-iloc1.heic')
  fs.writeFileSync(path.join(dir, outName), result)
  console.log(
    `${outName}: ${parsed.items.length} 项, iloc ${iloc.size} → ${rebuilt.length} 字节, 文件 ${buf.length} → ${result.length} 字节`,
  )
}
