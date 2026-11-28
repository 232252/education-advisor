// =============================================================
// zip 整包解压 — 首启解 dsh 运行时 / 首次转 PDF 解 office 组件
//
// 不用 extract-zip:它底下的 yauzl 2.10.0 在 Node 26 上解「压缩数据超过 32 KiB」的 DEFLATE
// 条目时不出数据,事件循环耗尽后进程以「unsettled top-level await」退出(Node 22 / 24 正常)。
// 应用今天跑在 Electron 内置的 Node 24 上,但 Electron 换到 26 线的那次升级会让「首次转 PDF」
// 在教师机上静默卡死 —— 而几十字节的小夹具在哪个 Node 上都是绿的。
//
// 两条路径,同一个校验(大小 + CRC-32):
//   - 压缩数据不超过 32 MiB 的条目(运行时归档里的一万多个小文件):一次读入、同步解压、
//     原生 CRC-32、整文件写出,每个文件只占 3 次系统调用;
//   - 更大的条目:fs 读流(按偏移读) → InflateRaw → 边写边算 CRC-32 → 文件写流。
// 归档不整包进内存(运行时归档 70–230 MB)。目录解析、条目名白名单与流式 CRC-32 复用 zip.ts。
//
// 契约:
//   - 先校验整份目录,再动目标目录:条目名越界、符号链接、加密、未知压缩法 → 整体拒绝;
//   - 每个条目解完核对大小与 CRC-32,不符则删掉刚写的文件并抛错;
//   - 源归档只打开一次,用完(含出错)关闭。
// =============================================================

import { createReadStream, createWriteStream, type ReadStream } from 'node:fs'
import fsp, { type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw, inflateRawSync, crc32 as zlibCrc32 } from 'node:zlib'
import {
  createCrc32,
  isSafeEntryName,
  METHOD_DEFLATE,
  METHOD_STORE,
  parseCentralEntry,
  type ZipDirectoryEntry,
} from './zip'

const SIG_LOCAL = 0x04034b50
const SIG_EOCD = 0x06054b50
const SIG_ZIP64_EOCD = 0x06064b50
const SIG_ZIP64_LOCATOR = 0x07064b50
const FLAG_ENCRYPTED = 0x0001
// unix 文件类型位(外部属性)
const S_IFMT = 0o170000
const S_IFREG = 0o100000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000
// EOCD 固定 22 字节,注释最长 64 KiB
const EOCD_TAIL = 22 + 0xffff

export interface ExtractZipResult {
  /** 写出的文件数(不含目录条目) */
  files: number
  /** 解压后的总字节数 */
  bytes: number
}

/** 读满 buffer;FileHandle.read 允许少读。 */
async function readFully(handle: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let done = 0
  while (done < buffer.length) {
    const { bytesRead } = await handle.read(buffer, done, buffer.length - done, position + done)
    if (bytesRead === 0) throw new Error('invalid zip: unexpected end of file')
    done += bytesRead
  }
}

/** 从磁盘读中央目录。zip64 结束记录与条目级扩展字段都认。 */
async function readDirectory(handle: FileHandle): Promise<ZipDirectoryEntry[]> {
  const size = (await handle.stat()).size
  const tailLen = Math.min(size, EOCD_TAIL)
  const tail = Buffer.alloc(tailLen)
  await readFully(handle, tail, size - tailLen)
  let eocdAt = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    // 注释长度必须正好顶到文件末尾,否则只是数据里碰巧出现的签名
    if (tail.readUInt32LE(i) === SIG_EOCD && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
      eocdAt = i
      break
    }
  }
  if (eocdAt < 0) throw new Error('invalid zip: EOCD not found')
  let count = tail.readUInt16LE(eocdAt + 10)
  let centralSize = tail.readUInt32LE(eocdAt + 12)
  let centralOffset = tail.readUInt32LE(eocdAt + 16)
  // 0xffff / 0xffffffff 是占位符,真实值在 zip64 结束记录里(定位符紧贴 EOCD 之前)
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    if (eocdAt < 20 || tail.readUInt32LE(eocdAt - 20) !== SIG_ZIP64_LOCATOR) {
      throw new Error('invalid zip: zip64 end record not found')
    }
    const recordAt = Number(tail.readBigUInt64LE(eocdAt - 12))
    const record = Buffer.alloc(56)
    if (recordAt + record.length > size)
      throw new Error('invalid zip: zip64 end record out of range')
    await readFully(handle, record, recordAt)
    if (record.readUInt32LE(0) !== SIG_ZIP64_EOCD)
      throw new Error('invalid zip: zip64 end record not found')
    count = Number(record.readBigUInt64LE(32))
    centralSize = Number(record.readBigUInt64LE(40))
    centralOffset = Number(record.readBigUInt64LE(48))
  }
  if (centralOffset + centralSize > size)
    throw new Error('invalid zip: central directory out of range')
  const central = Buffer.alloc(centralSize)
  await readFully(handle, central, centralOffset)
  const entries: ZipDirectoryEntry[] = []
  let pos = 0
  for (let i = 0; i < count; i++) {
    const parsed = parseCentralEntry(central, pos, i)
    entries.push(parsed.entry)
    pos = parsed.next
  }
  return entries
}

function isDirectoryEntry(entry: ZipDirectoryEntry): boolean {
  return entry.name.endsWith('/') || (entry.mode & S_IFMT) === S_IFDIR
}

/** 目录条目名去掉结尾斜杠后必须是目标目录内的相对路径。 */
function assertExtractable(entry: ZipDirectoryEntry): void {
  const type = entry.mode & S_IFMT
  if (!isSafeEntryName(entry.name.replace(/\/$/, ''))) {
    throw new Error(`unsafe entry name: "${entry.name}"`)
  }
  if (entry.flags & FLAG_ENCRYPTED) throw new Error(`encrypted entry: "${entry.name}"`)
  if (entry.method !== METHOD_STORE && entry.method !== METHOD_DEFLATE) {
    throw new Error(`unsupported compression method ${entry.method} for "${entry.name}"`)
  }
  if (type === S_IFLNK) throw new Error(`symlink entries are refused: "${entry.name}"`)
  // 0 = MS-DOS 工具没写 unix 类型位;其余只认普通文件与目录
  if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) {
    throw new Error(`unsupported entry type 0o${type.toString(8)} for "${entry.name}"`)
  }
}

/** 与 extract-zip 的取舍一致:归档带 unix 权限位就用它,否则文件 0644 / 目录 0755。 */
function fileMode(entry: ZipDirectoryEntry): number | undefined {
  const permissions = entry.mode & 0o777
  return entry.mode === 0 ? undefined : permissions
}

/**
 * 内存快路径:压缩数据一次读入、同步解压、原生 CRC-32、整文件写出。
 * 运行时归档里是一万多个小文件,每个文件只占 3 次系统调用,不走流。
 */
async function writeFromMemory(
  handle: FileHandle,
  entry: ZipDirectoryEntry,
  dataAt: number,
  target: string,
): Promise<void> {
  const compressed = Buffer.alloc(entry.compressedSize)
  if (compressed.length > 0) await readFully(handle, compressed, dataAt)
  let data: Buffer
  if (entry.method !== METHOD_DEFLATE) {
    data = compressed
  } else {
    try {
      // maxOutputLength 顶在目录声明的大小上:声明造假时解压在这里就被拦住(下限 1:空条目也合法)
      data = inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.uncompressedSize) })
    } catch (err) {
      // 超过声明大小,或压缩流本身损坏
      throw new Error(
        `inflated size of "${entry.name}" is not the ${entry.uncompressedSize} bytes the directory says (${err instanceof Error ? err.message : String(err)})`,
      )
    }
  }
  if (data.length !== entry.uncompressedSize) {
    throw new Error(
      `inflated size of "${entry.name}" is ${data.length}, the directory says ${entry.uncompressedSize}`,
    )
  }
  if (zlibCrc32(data) !== entry.crc) throw new Error(`CRC-32 mismatch for "${entry.name}"`)
  await fsp.writeFile(target, data, { mode: fileMode(entry) })
}

/** 流式路径(大条目):边写边算 CRC-32,内存占用与条目大小无关。 */
async function writeStreamed(
  handle: FileHandle,
  entry: ZipDirectoryEntry,
  dataAt: number,
  target: string,
): Promise<void> {
  const crc = createCrc32()
  let written = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      crc.update(chunk)
      written += chunk.length
      callback(null, chunk)
    },
  })
  // ReadStream 的 end 是含端点;fd 由 extractZipTo 持有,关掉 autoClose、用完统一关
  const source: ReadStream = createReadStream('', {
    fd: handle.fd,
    autoClose: false,
    start: dataAt,
    end: dataAt + entry.compressedSize - 1,
  })
  const output = createWriteStream(target, { mode: fileMode(entry) })
  if (entry.method === METHOD_DEFLATE) await pipeline(source, createInflateRaw(), counter, output)
  else await pipeline(source, counter, output)
  if (written !== entry.uncompressedSize) {
    throw new Error(
      `inflated size of "${entry.name}" is ${written}, the directory says ${entry.uncompressedSize}`,
    )
  }
  if (crc.digest() !== entry.crc) throw new Error(`CRC-32 mismatch for "${entry.name}"`)
}

/** 解一个文件条目到 target,核对大小与 CRC-32;不符或写失败时删掉刚写的文件。 */
async function extractEntry(
  handle: FileHandle,
  size: number,
  entry: ZipDirectoryEntry,
  target: string,
  smallEntryBytes: number,
): Promise<void> {
  const head = Buffer.alloc(30)
  if (entry.localOffset + head.length > size)
    throw new Error(`invalid zip: local header out of range for "${entry.name}"`)
  await readFully(handle, head, entry.localOffset)
  if (head.readUInt32LE(0) !== SIG_LOCAL)
    throw new Error(`invalid zip: bad local header for "${entry.name}"`)
  // 数据起点按本地头算:它的名称 / 扩展字段长度可以与中央目录不同
  const dataAt = entry.localOffset + head.length + head.readUInt16LE(26) + head.readUInt16LE(28)
  if (dataAt + entry.compressedSize > size)
    throw new Error(`invalid zip: data out of range for "${entry.name}"`)
  try {
    if (entry.compressedSize <= smallEntryBytes)
      await writeFromMemory(handle, entry, dataAt, target)
    else await writeStreamed(handle, entry, dataAt, target)
  } catch (err) {
    await fsp.rm(target, { force: true }).catch(() => undefined)
    throw err
  }
}

export interface ExtractZipOptions {
  /**
   * 压缩数据不超过这个大小的条目走内存快路径,更大的走流式。默认 32 MiB。
   * 只为测试强制走流式路径而暴露。
   */
  smallEntryBytes?: number
}

/**
 * 把 zipPath 整包解到 destDir(不存在则创建)。调用方负责在全新的暂存目录里解、
 * 失败后删除 —— 前面条目已落盘的文件不会被回滚。
 */
export async function extractZipTo(
  zipPath: string,
  destDir: string,
  { smallEntryBytes = 32 * 1024 * 1024 }: ExtractZipOptions = {},
): Promise<ExtractZipResult> {
  const handle = await fsp.open(zipPath, 'r')
  try {
    const entries = await readDirectory(handle)
    for (const entry of entries) assertExtractable(entry)
    const files = entries.filter((entry) => !isDirectoryEntry(entry))
    const result = {
      files: files.length,
      bytes: files.reduce((sum, entry) => sum + entry.uncompressedSize, 0),
    }
    await fsp.mkdir(destDir, { recursive: true })
    const size = (await handle.stat()).size
    // 归档里同一目录的条目通常连在一起:父目录没换就不必再 mkdir
    let lastParent = ''
    for (const entry of entries) {
      const target = join(destDir, ...entry.name.replace(/\/$/, '').split('/'))
      if (isDirectoryEntry(entry)) {
        await fsp.mkdir(target, { recursive: true, mode: fileMode(entry) })
        continue
      }
      const parent = dirname(target)
      if (parent !== lastParent) {
        await fsp.mkdir(parent, { recursive: true })
        lastParent = parent
      }
      await extractEntry(handle, size, entry, target, smallEntryBytes)
    }
    return result
  } finally {
    await handle.close()
  }
}
