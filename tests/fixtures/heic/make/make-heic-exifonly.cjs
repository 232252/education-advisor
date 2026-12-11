// 造「只有 Exif 方向、没有旋转变换」的 HEIC 夹具（用法见同目录 make-heic-fixtures.py 的头注释）。
// 用法（在这个目录里跑）: node make-heic-exifonly.cjs <夹具目录>
//
// 输入是 pillow-heif 存的 quadrant-exifN.heic：它同时写了旋转变换属性（irot / imir）与 Exif 标签。
// 这里把 ipma 里图项对 irot / imir 的关联去掉，存的像素没动——解码库不再转，只剩 Exif 方向可用。
// 为了不让 meta 里后面的 box 挪位（iloc 里是绝对偏移），省下来的字节补到 iinf 的项名里：meta 大小不变。
// 这个脚本独立于产品代码（只依赖 node:fs），免得夹具和被测的解析器一起错。
const fs = require('node:fs')
const path = require('node:path')

const fourcc = (buf, at) => String.fromCharCode(buf[at], buf[at + 1], buf[at + 2], buf[at + 3])

/** 列出一段里的子 box（不递归）。 */
function children(buf, start, end) {
  const out = []
  let p = start
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p)
    let header = 8
    if (size === 1) {
      if (p + 16 > end) break
      size = Number(buf.readBigUInt64BE(p + 8))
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

function stripTransforms(buf) {
  const meta = children(buf, 0, buf.length).find((b) => b.type === 'meta')
  const kids = children(buf, meta.body + 4, meta.start + meta.size)
  const iinf = kids.find((b) => b.type === 'iinf')
  const iprp = kids.find((b) => b.type === 'iprp')
  const iprpKids = children(buf, iprp.body, iprp.start + iprp.size)
  const ipco = iprpKids.find((b) => b.type === 'ipco')
  const ipma = iprpKids.find((b) => b.type === 'ipma')
  if (!iinf || !ipma || !ipco) throw new Error('文件结构不是预期的那一种（没有 iinf / ipco / ipma）')
  const props = children(buf, ipco.body, ipco.start + ipco.size).map((b) => b.type)
  const isTransform = (index) => props[index - 1] === 'irot' || props[index - 1] === 'imir'

  // --- iinf 里的项：id -> 类型，以及每条 infe 里项名的 NUL 结束符在哪
  const iinfVersion = buf[iinf.body]
  const iinfBodyStart = iinf.body + 4 + (iinfVersion === 0 ? 2 : 4)
  const itemTypes = new Map()
  const nameNull = new Map()
  for (const infe of children(buf, iinfBodyStart, iinf.start + iinf.size)) {
    if (infe.type !== 'infe') continue
    const v = buf[infe.body]
    if (v < 2) continue
    const idSize = v === 3 ? 4 : 2
    const id = v === 3 ? buf.readUInt32BE(infe.body + 4) : buf.readUInt16BE(infe.body + 4)
    itemTypes.set(id, fourcc(buf, infe.body + 4 + idSize + 2))
    const nameAt = infe.body + 4 + idSize + 2 + 4
    let nul = nameAt
    while (nul < infe.start + infe.size && buf[nul] !== 0) nul++
    if (nul < infe.start + infe.size) nameNull.set(infe.start, nul)
  }

  // --- 读 ipma
  let p = ipma.body
  const flags = buf.readUIntBE(p + 1, 3)
  p += 4
  const entryCount = buf.readUInt32BE(p)
  p += 4
  const idSize = flags & 1 ? 4 : 2
  const assocSize = flags & 2 ? 2 : 1
  const entries = []
  for (let i = 0; i < entryCount; i++) {
    const id = idSize === 2 ? buf.readUInt16BE(p) : buf.readUInt32BE(p)
    p += idSize
    const count = buf[p]
    p += 1
    const list = []
    for (let j = 0; j < count; j++) {
      list.push(assocSize === 2 ? buf.readUInt16BE(p) : buf[p])
      p += assocSize
    }
    entries.push({ id, list })
  }

  // --- 去掉所有图项（类型不是 Exif / mime）对 irot / imir 的关联
  let removed = 0
  for (const entry of entries) {
    const type = itemTypes.get(entry.id)
    if (type === 'Exif' || type === 'mime') continue
    const kept = entry.list.filter((raw) => !isTransform(assocSize === 2 ? raw & 0x7fff : raw & 0x7f))
    removed += entry.list.length - kept.length
    entry.list = kept
  }
  if (removed === 0) throw new Error('这张图本来就没有 irot / imir 关联')

  // --- 写回 ipma
  const out = [Buffer.from(buf.subarray(ipma.body, ipma.body + 4))]
  const count = Buffer.alloc(4)
  count.writeUInt32BE(entryCount)
  out.push(count)
  for (const entry of entries) {
    const id = Buffer.alloc(idSize)
    if (idSize === 2) id.writeUInt16BE(entry.id)
    else id.writeUInt32BE(entry.id)
    out.push(id, Buffer.from([entry.list.length]))
    for (const raw of entry.list) {
      if (assocSize === 2) {
        const b = Buffer.alloc(2)
        b.writeUInt16BE(raw)
        out.push(b)
      } else {
        out.push(Buffer.from([raw]))
      }
    }
  }
  const body = Buffer.concat(out)
  const newIpma = Buffer.alloc(8 + body.length)
  newIpma.writeUInt32BE(newIpma.length, 0)
  newIpma.write('ipma', 4)
  body.copy(newIpma, 8)
  const saved = ipma.size - newIpma.length
  if (saved !== removed * assocSize) throw new Error(`ipma 少了 ${saved} 字节，预期 ${removed * assocSize}`)

  // --- 包着 ipma 的 iprp 也要跟着短 saved 字节
  const newIprp = Buffer.concat([
    buf.subarray(iprp.start, ipma.start),
    newIpma,
    buf.subarray(ipma.start + ipma.size, iprp.start + iprp.size),
  ])
  newIprp.writeUInt32BE(newIprp.length, 0)

  // --- 在 iinf 的第一个带项名的 infe 里补回 saved 字节（项名的 NUL 之前插空格）
  let padded = false
  const parts = [buf.subarray(iinf.start, iinfBodyStart)]
  for (const infe of children(buf, iinfBodyStart, iinf.start + iinf.size)) {
    const nul = nameNull.get(infe.start)
    if (!padded && nul !== undefined && infe.type === 'infe') {
      const grown = Buffer.alloc(infe.size + saved)
      buf.copy(grown, 0, infe.start, nul)
      Buffer.alloc(saved, 0x20).copy(grown, nul - infe.start)
      buf.copy(grown, nul - infe.start + saved, nul, infe.start + infe.size)
      grown.writeUInt32BE(grown.length, 0)
      parts.push(grown)
      padded = true
    } else {
      parts.push(buf.subarray(infe.start, infe.start + infe.size))
    }
  }
  if (!padded) throw new Error('没找到可以补字节的项名')
  const newIinf = Buffer.concat(parts)
  newIinf.writeUInt32BE(newIinf.length, 0)

  // --- 拼回整份文件：iinf 长了 saved，iprp 短了 saved，其余原样
  const result = Buffer.concat([
    buf.subarray(0, iinf.start),
    newIinf,
    buf.subarray(iinf.start + iinf.size, iprp.start),
    newIprp,
    buf.subarray(iprp.start + iprp.size),
  ])
  if (result.length !== buf.length) throw new Error(`文件长度变了：${buf.length} -> ${result.length}`)
  return { result, removed, saved }
}

const dir = path.resolve(process.argv[2] || '..')
for (const orientation of [2, 3, 4, 5, 6, 7, 8]) {
  const input = path.join(dir, `quadrant-exif${orientation}.heic`)
  const { result, removed, saved } = stripTransforms(fs.readFileSync(input))
  const output = path.join(dir, `quadrant-exifonly${orientation}.heic`)
  fs.writeFileSync(output, result)
  console.log(`${path.basename(input)} -> ${path.basename(output)}: 去掉 ${removed} 处关联，项名补 ${saved} 字节`)
}
