// =============================================================
// ZIP 归档工具 — 纯 Node 内置实现(zlib + CRC32),无第三方依赖
//
// 用途: 全量数据备份/恢复 (backup-service) 的内存读写; 整包解压给运行时用
//       (zip-extract.ts, 首启解 dsh 运行时 / 首次转 PDF 解 office 组件)。
// 设计:
//   - 写入: deflate 压缩(method 8), 文件名 UTF-8 (GP bit 11)
//   - 读取: 从 EOCD 定位 central directory, 逐条目解压并校验 CRC32
//   - 安全: 条目名白名单校验(相对路径/无 .. /无盘符),防 zip-slip
//   - 限制: 内存读取不支持 zip64 结束记录(单包 < 4GB,应用数据量级远小于此);
//           条目级 zip64 扩展字段由共享的目录解析认
//   - 共用: CRC32(一次性与流式)、条目名白名单、中央目录条目解析
// =============================================================

import fsp from 'node:fs/promises'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_EOCD = 0x06054b50
export const METHOD_DEFLATE = 8
export const METHOD_STORE = 0
const GP_UTF8 = 0x0800
const MAX_ZIP_SIZE = 0xffffffff // 4GB - 1 (zip64 不支持)
// 防 zip bomb: 单条目解压输出上限。应用数据(名单/事件/设置)量级远小于此;
// 恶意备份包可把几 KB 压缩流声明成 GB 级输出,无上限会 OOM。
const MAX_ENTRY_UNCOMPRESSED = 512 * 1024 * 1024 // 512MB
// 防多条目合计炸弹: 每条目都合法但总量 GB 级仍会 OOM(全量驻留内存)。
const MAX_TOTAL_UNCOMPRESSED = 1024 * 1024 * 1024 // 1GB

// ---------- CRC32 ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

export interface Crc32 {
  update(chunk: Buffer | Uint8Array): void
  digest(): number
}

/** 流式 CRC-32:分块喂入,digest() 给出无符号 32 位结果。整包解压边写边算用。 */
export function createCrc32(): Crc32 {
  let c = 0xffffffff
  return {
    update(chunk) {
      for (let i = 0; i < chunk.length; i++) {
        c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8)
      }
    },
    digest: () => (c ^ 0xffffffff) >>> 0,
  }
}

function crc32(buf: Buffer): number {
  const crc = createCrc32()
  crc.update(buf)
  return crc.digest()
}

// ---------- 条目名安全校验 ----------

/**
 * 校验 zip 条目名是否安全(防 zip-slip / 绝对路径 / 盘符 / 父目录穿越)。
 * 合法条目名: 相对路径, 正斜杠分隔, 无空段开头, 无 .. 段。
 */
export function isSafeEntryName(name: string): boolean {
  if (typeof name !== 'string' || name.length === 0 || name.length > 1024) return false
  if (name.includes('\0')) return false
  if (name.includes('\\')) return false
  if (name.startsWith('/') || name.includes(':')) return false
  const segments = name.split('/')
  if (segments.includes('') || segments.includes('.')) return false
  if (segments.includes('..')) return false
  return true
}

// ---------- DOS 时间 ----------

function toDosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear())
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const dateVal = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, date: dateVal }
}

// ---------- 写入 ----------

interface ZipInput {
  name: string
  data: Buffer
}

/**
 * 在内存中构建 zip 归档。
 * 返回单个 Buffer(应用数据量级下内存可控,备份写入走 atomicWrite)。
 */
export function createZip(entries: ZipInput[], mtime = new Date()): Buffer {
  const { time, date } = toDosDateTime(mtime)
  const localChunks: Buffer[] = []
  const centralChunks: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf-8')
    const crc = crc32(entry.data)
    const compressed = deflateRawSync(entry.data, { level: 6 })
    // 压缩无收益时退回 store,避免负优化
    const useDeflate = compressed.length < entry.data.length
    const method = useDeflate ? METHOD_DEFLATE : METHOD_STORE
    const payload = useDeflate ? compressed : entry.data

    const local = Buffer.alloc(30)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(GP_UTF8, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28) // extra len

    localChunks.push(local, nameBuf, payload)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(SIG_CENTRAL, 0)
    central.writeUInt16LE(20, 4) // version made by
    central.writeUInt16LE(20, 6) // version needed
    central.writeUInt16LE(GP_UTF8, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30) // extra len
    central.writeUInt16LE(0, 32) // comment len
    central.writeUInt16LE(0, 34) // disk start
    central.writeUInt16LE(0, 36) // internal attrs
    central.writeUInt32LE(0, 38) // external attrs
    central.writeUInt32LE(offset, 42)
    centralChunks.push(central, nameBuf)

    offset += local.length + nameBuf.length + payload.length
  }

  const centralBuf = Buffer.concat(centralChunks)
  if (offset + centralBuf.length + 22 > MAX_ZIP_SIZE) {
    throw new Error('zip size exceeds 4GB (zip64 unsupported)')
  }

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(SIG_EOCD, 0)
  eocd.writeUInt16LE(0, 4) // disk
  eocd.writeUInt16LE(0, 6) // cd disk
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20) // comment len

  return Buffer.concat([...localChunks, centralBuf, eocd])
}

// ---------- 读取 ----------

interface ZipEntry {
  name: string
  data: Buffer
}

/** 中央目录里的一条记录。 */
export interface ZipDirectoryEntry {
  name: string
  flags: number
  method: number
  crc: number
  compressedSize: number
  uncompressedSize: number
  localOffset: number
  /** 外部属性里的 unix 权限位;MS-DOS / Windows 工具打的包为 0 */
  mode: number
}

const ZIP64_EXTRA = 0x0001

/** zip64 扩展字段(0x0001)里的 8 字节值,按「未压缩大小、压缩大小、本地头偏移」的文件顺序。 */
function zip64Values(extra: Buffer): number[] {
  const values: number[] = []
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at)
    const size = extra.readUInt16LE(at + 2)
    const end = at + 4 + size
    if (end > extra.length) break
    if (id === ZIP64_EXTRA) {
      for (let i = at + 4; i + 8 <= end; i += 8) values.push(Number(extra.readBigUInt64LE(i)))
    }
    at = end
  }
  return values
}

/**
 * 解析中央目录第 index 条记录,返回条目与下一条的偏移。
 * 签名不对、名称越界直接抛错 —— 名称越界时 toString 会静默截断,可能把恶意名截成
 * 合法名绕过白名单。经典与条目级 zip64 都认;内存读取与磁盘解压共用这一份。
 */
export function parseCentralEntry(
  central: Buffer,
  pos: number,
  index: number,
): { entry: ZipDirectoryEntry; next: number } {
  if (pos + 46 > central.length || central.readUInt32LE(pos) !== SIG_CENTRAL) {
    throw new Error(`invalid zip: bad central directory entry #${index}`)
  }
  const nameLen = central.readUInt16LE(pos + 28)
  const extraLen = central.readUInt16LE(pos + 30)
  const commentLen = central.readUInt16LE(pos + 32)
  if (pos + 46 + nameLen > central.length) {
    throw new Error(`invalid zip: entry name out of range #${index}`)
  }
  // 扩展字段只列出「固定槽位是占位符 0xffffffff」的那几项,顺序固定
  const zip64 = zip64Values(central.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen))
  const slot = (fixed: number): number => {
    if (fixed !== 0xffffffff) return fixed
    const value = zip64.shift()
    if (value === undefined)
      throw new Error(`invalid zip: zip64 extra field is missing a value #${index}`)
    return value
  }
  return {
    entry: {
      name: central.toString('utf-8', pos + 46, pos + 46 + nameLen),
      flags: central.readUInt16LE(pos + 8),
      method: central.readUInt16LE(pos + 10),
      crc: central.readUInt32LE(pos + 16),
      // 未压缩大小在前、压缩大小在后:顺序不能反
      uncompressedSize: slot(central.readUInt32LE(pos + 24)),
      compressedSize: slot(central.readUInt32LE(pos + 20)),
      localOffset: slot(central.readUInt32LE(pos + 42)),
      mode: (central.readUInt32LE(pos + 38) >>> 16) & 0xffff,
    },
    next: pos + 46 + nameLen + extraLen + commentLen,
  }
}

/** 从 Buffer 解析 zip(整包读入内存后解析)。条目名不合法时抛错。 */
export function readZipBuffer(buf: Buffer): ZipEntry[] {
  // 1. 从尾部扫描 EOCD(倒序找签名,注释最长 64KB)
  const scanStart = Math.max(0, buf.length - 22 - 0xffff)
  let eocdPos = -1
  for (let i = buf.length - 22; i >= scanStart; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocdPos = i
      break
    }
  }
  if (eocdPos < 0) throw new Error('invalid zip: EOCD not found')

  const entryCount = buf.readUInt16LE(eocdPos + 10)
  const cdSize = buf.readUInt32LE(eocdPos + 12)
  const cdOffset = buf.readUInt32LE(eocdPos + 16)
  if (cdOffset + cdSize > eocdPos) throw new Error('invalid zip: central directory out of range')

  const entries: ZipEntry[] = []
  let pos = cdOffset
  let totalUncompressed = 0

  for (let i = 0; i < entryCount; i++) {
    const { entry, next } = parseCentralEntry(buf, pos, i)
    const { name, method, localOffset } = entry
    const crc = entry.crc
    const csize = entry.compressedSize
    const usize = entry.uncompressedSize
    if (!isSafeEntryName(name)) {
      throw new Error(`unsafe zip entry name: "${name}"`)
    }

    // 2. 定位 local header(local 头自身的 name/extra 长度可能与 central 不同,必须按 local 解析)
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new Error(`invalid zip: bad local header for "${name}"`)
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    if (dataStart + csize > buf.length) {
      throw new Error(`invalid zip: data out of range for "${name}"`)
    }
    const compressed = buf.subarray(dataStart, dataStart + csize)

    // 防 zip bomb: 声明解压尺寸超上限的条目在解压前就拒绝(不分配内存)。
    if (usize > MAX_ENTRY_UNCOMPRESSED) {
      throw new Error(`zip entry "${name}" uncompressed size too large (${usize} bytes)`)
    }
    // 防多条目合计炸弹: 累计声明总量超上限同样在解压前拒绝。
    totalUncompressed += usize
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
      throw new Error(`zip total uncompressed size too large (> ${MAX_TOTAL_UNCOMPRESSED} bytes)`)
    }
    let data: Buffer
    if (method === METHOD_STORE) {
      data = Buffer.from(compressed)
    } else if (method === METHOD_DEFLATE) {
      // maxOutputLength 是硬上限: 即使声明 usize 造假,实际解压超限也立即中止。
      data = inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED })
    } else {
      throw new Error(`unsupported compression method ${method} for "${name}"`)
    }

    if (data.length !== usize) {
      throw new Error(`zip entry "${name}" size mismatch`)
    }
    if (crc32(data) !== crc) {
      throw new Error(`zip entry "${name}" CRC mismatch`)
    }
    entries.push({ name, data })
    pos = next
  }

  return entries
}

/** 读取 zip 文件并解析。 */
export async function readZipFile(zipPath: string): Promise<ZipEntry[]> {
  const buf = await fsp.readFile(zipPath)
  return readZipBuffer(buf)
}
