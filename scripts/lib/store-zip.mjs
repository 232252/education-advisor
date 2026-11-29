// zip writer (STORE) and reader (central directory + one entry at a time).
// STORE-method zip (method 0). NSIS then LZMA-compresses the installer once.
// A deflated zip inside that 7z barely compresses again and the Setup grows.
//
// The reader inflates synchronously and does not use extract-zip: the stream
// chain in yauzl 2.10.0 (under extract-zip 2.0.1) never yields data for DEFLATE
// entries on Node 26 (fine on Node 22 / 24). Build scripts run on the pinned Node.
import { closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { constants as zlibConstants, crc32, inflateRawSync } from 'node:zlib'

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const EOCD = 0x06054b50
const ZIP64_EOCD = 0x06064b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EXTRA = 0x0001
const FLAG_ENCRYPTED = 0x0001
// Unix mode bits (part of the external attributes): file type and permission.
const S_IFMT = 0o170000
const S_IFLNK = 0o120000
const STORE = 0
const DEFLATE = 8
// DOS date 1980-01-01, time 00:00 — stable bytes when the tree is unchanged.
const DOS_TIME = 0
const DOS_DATE = 33

function dosName(name) {
  const normalized = name.replaceAll('\\', '/')
  if (normalized.startsWith('/') || normalized.split('/').includes('..')) {
    throw new Error(`zip path is not relative: ${name}`)
  }
  return normalized
}

/**
 * @param {string} outPath
 * @param {{ name: string, data: Buffer, mode?: number }[]} entries
 */
export function writeStoreZip(outPath, entries) {
  if (entries.length > 0xffff) {
    throw new Error(`zip has ${entries.length} files; classic zip holds at most 65535`)
  }
  const fd = openSync(outPath, 'w')
  const locals = []
  let offset = 0
  try {
    for (const entry of entries) {
      const name = Buffer.from(dosName(entry.name), 'utf8')
      const data = entry.data
      const crc = crc32(data) >>> 0
      const mode = entry.mode ?? 0o644
      const local = Buffer.alloc(30 + name.length)
      local.writeUInt32LE(LOCAL, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(0x0800, 6)
      local.writeUInt16LE(0, 8)
      local.writeUInt16LE(DOS_TIME, 10)
      local.writeUInt16LE(DOS_DATE, 12)
      local.writeUInt32LE(crc, 14)
      local.writeUInt32LE(data.length, 18)
      local.writeUInt32LE(data.length, 22)
      local.writeUInt16LE(name.length, 26)
      local.writeUInt16LE(0, 28)
      name.copy(local, 30)
      writeSync(fd, local)
      writeSync(fd, data)
      locals.push({ name, crc, size: data.length, offset, mode })
      offset += local.length + data.length
      if (offset > 0xffffffff) throw new Error('zip exceeds 4 GiB')
    }
    const centralStart = offset
    for (const item of locals) {
      const central = Buffer.alloc(46 + item.name.length)
      central.writeUInt32LE(CENTRAL, 0)
      central.writeUInt16LE((3 << 8) | 20, 4)
      central.writeUInt16LE(20, 6)
      central.writeUInt16LE(0x0800, 8)
      central.writeUInt16LE(0, 10)
      central.writeUInt16LE(DOS_TIME, 12)
      central.writeUInt16LE(DOS_DATE, 14)
      central.writeUInt32LE(item.crc, 16)
      central.writeUInt32LE(item.size, 20)
      central.writeUInt32LE(item.size, 24)
      central.writeUInt16LE(item.name.length, 28)
      central.writeUInt16LE(0, 30)
      central.writeUInt16LE(0, 32)
      central.writeUInt16LE(0, 34)
      central.writeUInt16LE(0, 36)
      // mode may be a full POSIX st.mode (0o100755: file-type bits included). `<<` is a signed
      // 32-bit shift, so the type bit lands in the sign bit; write the attributes unsigned.
      central.writeUInt32LE(((item.mode & 0xffff) << 16) >>> 0, 38)
      central.writeUInt32LE(item.offset, 42)
      item.name.copy(central, 46)
      writeSync(fd, central)
      offset += central.length
    }
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(EOCD, 0)
    eocd.writeUInt16LE(0, 4)
    eocd.writeUInt16LE(0, 6)
    eocd.writeUInt16LE(locals.length, 8)
    eocd.writeUInt16LE(locals.length, 10)
    eocd.writeUInt32LE(offset - centralStart, 12)
    eocd.writeUInt32LE(centralStart, 16)
    eocd.writeUInt16LE(0, 20)
    writeSync(fd, eocd)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Method of the first local file header. STORE is 0. Does not inflate. */
export function firstZipMethod(zipPath) {
  const fd = openSync(zipPath, 'r')
  try {
    const head = Buffer.alloc(30)
    const n = readSync(fd, head, 0, 30, 0)
    if (n < 30 || head.readUInt32LE(0) !== LOCAL) return null
    return head.readUInt16LE(8)
  } finally {
    closeSync(fd)
  }
}

/** Reads the whole buffer or throws: readSync may legally return fewer bytes. */
function readFully(fd, buffer, position) {
  let done = 0
  while (done < buffer.length) {
    const read = readSync(fd, buffer, done, buffer.length - done, position + done)
    if (read === 0) throw new Error('unexpected end of zip')
    done += read
  }
  return buffer
}

/** The 8-byte values of a zip64 extended information extra field, in file order. */
function zip64Values(extra) {
  const values = []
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
 * Central directory entries: { name, method, flags, crc, compressedSize,
 * uncompressedSize, localOffset }. Classic and zip64 records both; a damaged
 * directory throws instead of returning a guess.
 * @param {string} zipPath
 */
export function readZipDirectory(zipPath) {
  const fd = openSync(zipPath, 'r')
  try {
    const size = fstatSync(fd).size
    const tailLen = Math.min(size, 22 + 0xffff)
    const tail = Buffer.alloc(tailLen)
    readFully(fd, tail, size - tailLen)
    let eocdAt = -1
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
        eocdAt = i
        break
      }
    }
    if (eocdAt < 0) throw new Error('zip is missing its end record')
    let count = tail.readUInt16LE(eocdAt + 10)
    let centralSize = tail.readUInt32LE(eocdAt + 12)
    let centralOffset = tail.readUInt32LE(eocdAt + 16)
    // 0xffff / 0xffffffff are placeholders; the real values sit in the zip64 end record.
    if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      if (eocdAt < 20 || tail.readUInt32LE(eocdAt - 20) !== ZIP64_LOCATOR) {
        throw new Error('zip64 end record is missing')
      }
      const recordAt = Number(tail.readBigUInt64LE(eocdAt - 20 + 8))
      const record = Buffer.alloc(56)
      if (recordAt + record.length > size) throw new Error('zip64 end record is out of bounds')
      readFully(fd, record, recordAt)
      if (record.readUInt32LE(0) !== ZIP64_EOCD) throw new Error('zip64 end record is missing')
      count = Number(record.readBigUInt64LE(32))
      centralSize = Number(record.readBigUInt64LE(40))
      centralOffset = Number(record.readBigUInt64LE(48))
    }
    if (centralOffset + centralSize > size) throw new Error('zip central directory is out of bounds')
    const central = Buffer.alloc(centralSize)
    readFully(fd, central, centralOffset)
    const entries = []
    let cursor = 0
    for (let i = 0; i < count; i++) {
      if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== CENTRAL) {
        throw new Error('zip central directory is truncated')
      }
      const flags = central.readUInt16LE(cursor + 8)
      const nameLen = central.readUInt16LE(cursor + 28)
      const extraLen = central.readUInt16LE(cursor + 30)
      const commentLen = central.readUInt16LE(cursor + 32)
      if (cursor + 46 + nameLen + extraLen + commentLen > central.length) {
        throw new Error('zip central directory is truncated')
      }
      const zip64 = zip64Values(central.subarray(cursor + 46 + nameLen, cursor + 46 + nameLen + extraLen))
      // The extra field lists only the placeholder slots, always in this order:
      // uncompressed size, compressed size, local header offset.
      const slot = (fixed) => {
        if (fixed !== 0xffffffff) return fixed
        if (zip64.length === 0) throw new Error('zip64 extra field is missing a value')
        return zip64.shift()
      }
      const uncompressedSize = slot(central.readUInt32LE(cursor + 24))
      const compressedSize = slot(central.readUInt32LE(cursor + 20))
      const localOffset = slot(central.readUInt32LE(cursor + 42))
      entries.push({
        name: central.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8'),
        method: central.readUInt16LE(cursor + 10),
        flags,
        crc: central.readUInt32LE(cursor + 16),
        mode: (central.readUInt32LE(cursor + 38) >>> 16) & 0xffff,
        compressedSize,
        uncompressedSize,
        localOffset,
      })
      cursor += 46 + nameLen + extraLen + commentLen
    }
    return entries
  } finally {
    closeSync(fd)
  }
}

/** Reads and inflates one entry through an open descriptor; size and CRC-32 must match. */
function inflateEntry(fd, size, entry) {
  const { name } = entry
  if (entry.localOffset + 30 > size) throw new Error(`${name}: local file header is out of bounds`)
  const head = Buffer.alloc(30)
  readFully(fd, head, entry.localOffset)
  if (head.readUInt32LE(0) !== LOCAL) throw new Error(`${name}: local file header signature is wrong`)
  const dataAt = entry.localOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
  if (dataAt + entry.compressedSize > size) throw new Error(`${name}: file data is out of bounds`)
  const compressed = Buffer.alloc(entry.compressedSize)
  if (compressed.length > 0) readFully(fd, compressed, dataAt)
  // finishFlush tolerates a stream that was cut after a sync flush; size and CRC below still decide.
  const data =
    entry.method === DEFLATE ? inflateRawSync(compressed, { finishFlush: zlibConstants.Z_SYNC_FLUSH }) : compressed
  if (data.length !== entry.uncompressedSize) {
    throw new Error(`${name} inflates to ${data.length} bytes, the directory says ${entry.uncompressedSize}`)
  }
  if ((crc32(data) >>> 0) !== entry.crc) throw new Error(`${name} fails its CRC-32 check`)
  return data
}

/** STORE and DEFLATE only; encryption and anything else throw before a byte is read. */
function assertInflatable(entry) {
  if (entry.flags & FLAG_ENCRYPTED) throw new Error(`${entry.name} is encrypted`)
  if (entry.method !== STORE && entry.method !== DEFLATE) {
    throw new Error(
      `${entry.name} uses compression method ${entry.method}; only STORE (0) and DEFLATE (8) are supported`,
    )
  }
}

/**
 * The inflated bytes of one entry, verified against its size and CRC-32.
 * Never writes to disk.
 * @param {string} zipPath
 * @param {string} name
 */
export function readZipEntry(zipPath, name) {
  const entry = readZipDirectory(zipPath).find((item) => item.name === name)
  if (!entry) throw new Error(`zip has no entry named ${name}`)
  assertInflatable(entry)
  const fd = openSync(zipPath, 'r')
  try {
    return inflateEntry(fd, fstatSync(fd).size, entry)
  } finally {
    closeSync(fd)
  }
}

/** A name that stays inside the extraction root: relative, no drive, no '.' / '..' / empty segment. */
function assertSafeEntryName(entry) {
  const name = entry.name.replace(/\/$/, '')
  const parts = name.split('/')
  const unsafe =
    name.length === 0 ||
    name.includes('\\') ||
    name.includes('\0') ||
    name.includes(':') ||
    parts.some((part) => part === '' || part === '.' || part === '..')
  if (unsafe) throw new Error(`unsafe entry name in zip: ${entry.name}`)
  if ((entry.mode & S_IFMT) === S_IFLNK) throw new Error(`${entry.name} is a symlink; extraction refuses symlinks`)
}

/**
 * Unpacks the whole archive under dir (one file per entry, directories created
 * as needed). Every entry is checked first — a single unsafe, encrypted,
 * symlinked or exotic entry rejects the archive before dir is created.
 * Build-time use only: synchronous, one entry at a time.
 * @param {string} zipPath
 * @param {string} dir
 * @returns {{ files: number, bytes: number }}
 */
export function extractZipSync(zipPath, dir) {
  const entries = readZipDirectory(zipPath)
  for (const entry of entries) {
    assertSafeEntryName(entry)
    assertInflatable(entry)
  }
  const files = entries.filter((entry) => !entry.name.endsWith('/'))
  for (const entry of entries.filter((item) => item.name.endsWith('/'))) {
    mkdirSync(join(dir, ...entry.name.replace(/\/$/, '').split('/')), { recursive: true })
  }
  const fd = openSync(zipPath, 'r')
  try {
    const size = fstatSync(fd).size
    for (const entry of files) {
      const target = join(dir, ...entry.name.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, inflateEntry(fd, size, entry))
    }
  } finally {
    closeSync(fd)
  }
  return { files: files.length, bytes: files.reduce((sum, entry) => sum + entry.uncompressedSize, 0) }
}

/** Central-directory names. Enough for the packaging check; does not inflate. */
export function listZipEntries(zipPath) {
  return readZipDirectory(zipPath).map((entry) => entry.name)
}
