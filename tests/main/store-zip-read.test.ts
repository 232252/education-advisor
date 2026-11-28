// =============================================================
// zip 读取契约(中心目录 + 单条目解压)—— 构建脚本从官方 Node 归档里取可执行文件用。
//
// 背景(batch206):此前用 extract-zip 解压。它在 Node 26 上解 DEFLATE 条目时挂死
// (底下的 yauzl 2.10.0 流式解压链不出数据;Node 22 / 24 正常)。CI 与随包 Node 升到 26
// 之后构建路径不能再依赖它,改为自己读目录、同步解出单个条目。
//
// 契约:
//   - STORE 与 DEFLATE 都能解,结果与写入前的字节一致;
//   - data descriptor 条目(本地头大小为 0)以中央目录为准;
//   - zip64 结束记录 / zip64 扩展字段都能读;
//   - CRC-32 对不上、条目加密、未知压缩方法、目录损坏 → 抛错,不返回半份数据。
// =============================================================

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractZipSync,
  listZipEntries,
  readZipDirectory,
  readZipEntry,
  writeStoreZip,
} from '../../scripts/lib/store-zip.mjs'
import { buildZip, noise } from './helpers/zip-fixture'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})
function zipFile(bytes: Buffer, name = 'fixture.zip') {
  const dir = mkdtempSync(join(tmpdir(), 'ea-store-zip-'))
  dirs.push(dir)
  const path = join(dir, name)
  writeFileSync(path, bytes)
  return path
}

/** scripts/lib 的 .mjs 没有类型声明,读取结果在这里标注一次。 */
type ZipEntry = {
  name: string
  method: number
  flags: number
  crc: number
  compressedSize: number
  uncompressedSize: number
  localOffset: number
}

const BINARY = noise(300_000)
const TEXT = Buffer.from('console.log("hello")\n'.repeat(400))

describe('readZipDirectory', () => {
  it('round-trips a zip written by writeStoreZip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ea-store-zip-'))
    dirs.push(dir)
    const path = join(dir, 'store.zip')
    writeStoreZip(path, [
      { name: 'node_modules/a/package.json', data: Buffer.from('{"name":"a"}'), mode: 0o644 },
      { name: 'bin/tool', data: BINARY, mode: 0o755 },
    ])
    const entries = readZipDirectory(path) as ZipEntry[]
    expect(entries.map((entry) => entry.name)).toEqual(['node_modules/a/package.json', 'bin/tool'])
    expect(entries[1]).toMatchObject({
      method: 0,
      compressedSize: BINARY.length,
      uncompressedSize: BINARY.length,
      crc: crc32(BINARY) >>> 0,
      localOffset: Buffer.byteLength('{"name":"a"}') + 30 + 'node_modules/a/package.json'.length,
    })
    expect(listZipEntries(path)).toEqual(['node_modules/a/package.json', 'bin/tool'])
  })

  it('reads every method the reader can inflate, plus a UTF-8 name and an empty entry', () => {
    const path = zipFile(
      buildZip([
        { name: 'bin/node', data: BINARY, method: 8 },
        { name: '说明.md', data: TEXT },
        { name: 'empty.txt', data: Buffer.alloc(0), method: 8 },
        { name: 'script.js', data: TEXT, method: 8 },
      ]),
    )
    const entries = readZipDirectory(path) as ZipEntry[]
    expect(entries.map((entry) => [entry.name, entry.method, entry.uncompressedSize])).toEqual([
      ['bin/node', 8, BINARY.length],
      ['说明.md', 0, TEXT.length],
      ['empty.txt', 8, 0],
      ['script.js', 8, TEXT.length],
    ])
    // 目录记录的是压缩后的字节数,不是原始大小
    expect(entries[3].compressedSize).toBeLessThan(TEXT.length / 4)
  })

  it('reads a zip64 end record and zip64 extra fields', () => {
    const path = zipFile(
      buildZip(
        [
          { name: 'small.txt', data: TEXT },
          { name: 'bin/node', data: BINARY, method: 8, zip64: true },
        ],
        { zip64Eocd: true },
      ),
    )
    const entries = readZipDirectory(path) as ZipEntry[]
    expect(entries.map((entry) => entry.uncompressedSize)).toEqual([TEXT.length, BINARY.length])
    expect(entries[1].localOffset).toBe(30 + 'small.txt'.length + TEXT.length)
    expect(entries[1].compressedSize).toBeLessThan(BINARY.length + 1000)
    expect(readZipEntry(path, 'bin/node').equals(BINARY)).toBe(true)
    expect(listZipEntries(path)).toEqual(['small.txt', 'bin/node'])
  })

  it('fails closed on a missing or truncated end record / central directory', () => {
    const good = buildZip([{ name: 'a.txt', data: TEXT }])
    expect(() => readZipDirectory(zipFile(good.subarray(0, 10), 'tiny.zip'))).toThrow(/end record/)
    // 结束记录还在,但中央目录声称的长度超出文件
    const cut = Buffer.from(good)
    cut.writeUInt32LE(0x7fffffff, good.length - 10)
    expect(() => readZipDirectory(zipFile(cut, 'cut.zip'))).toThrow(/central directory/)
    // 中央目录里某个条目的签名不对
    const broken = Buffer.from(good)
    broken.writeUInt32LE(0, 30 + 'a.txt'.length + TEXT.length)
    expect(() => readZipDirectory(zipFile(broken, 'broken.zip'))).toThrow(/truncated/)
  })
})

describe('readZipEntry', () => {
  it('returns the original bytes for STORE and DEFLATE entries', () => {
    const path = zipFile(
      buildZip([
        { name: 'stored.bin', data: BINARY },
        { name: 'deflated.bin', data: BINARY, method: 8 },
        { name: 'deflated-empty.bin', data: Buffer.alloc(0), method: 8 },
      ]),
    )
    expect(readZipEntry(path, 'stored.bin').equals(BINARY)).toBe(true)
    expect(readZipEntry(path, 'deflated.bin').equals(BINARY)).toBe(true)
    expect(readZipEntry(path, 'deflated-empty.bin')).toEqual(Buffer.alloc(0))
  })

  it('takes sizes from the central directory when the local header has none (data descriptor)', () => {
    const path = zipFile(
      buildZip(
        [
          { name: 'streamed.bin', data: BINARY, method: 8, flags: 0x0808 },
          { name: 'after.bin', data: TEXT },
        ],
        { descriptor: true },
      ),
    )
    expect(readZipEntry(path, 'streamed.bin').equals(BINARY)).toBe(true)
    expect(readZipEntry(path, 'after.bin').equals(TEXT)).toBe(true)
  })

  it('starts the data after the local extra field (local and central extra fields may differ)', () => {
    const a = 'a.bin'
    const b = 'b.bin'
    const base = buildZip([
      { name: a, data: BINARY, method: 8 },
      { name: b, data: TEXT },
    ])
    // 给 a 的本地头塞一个 8 字节扩展字段:其后所有偏移顺延 8(中央目录不认识这个字段)
    const extra = Buffer.from([0x5a, 0x5a, 0x04, 0x00, 1, 2, 3, 4])
    const cut = 30 + a.length
    const shifted = Buffer.concat([base.subarray(0, cut), extra, base.subarray(cut)])
    shifted.writeUInt16LE(extra.length, 28)
    const centralAt = base.readUInt32LE(base.length - 22 + 16)
    const eocdAt = shifted.length - 22
    shifted.writeUInt32LE(centralAt + extra.length, eocdAt + 16)
    const bCentral = centralAt + extra.length + 46 + a.length
    shifted.writeUInt32LE(shifted.readUInt32LE(bCentral + 42) + extra.length, bCentral + 42)
    const path = zipFile(shifted, 'extra.zip')
    expect(readZipEntry(path, 'a.bin').equals(BINARY)).toBe(true)
    expect(readZipEntry(path, 'b.bin').equals(TEXT)).toBe(true)
  })

  it('refuses a CRC mismatch, an encrypted entry, an unknown method and an absent entry', () => {
    const path = zipFile(
      buildZip([
        { name: 'corrupt.bin', data: BINARY, method: 8, crc: 0xdeadbeef },
        { name: 'secret.bin', data: TEXT, flags: 0x0801 },
        { name: 'lzma.bin', data: TEXT, method: 14 },
      ]),
    )
    expect(() => readZipEntry(path, 'corrupt.bin')).toThrow(/CRC-32/)
    expect(() => readZipEntry(path, 'secret.bin')).toThrow(/encrypted/)
    expect(() => readZipEntry(path, 'lzma.bin')).toThrow(/compression method/)
    expect(() => readZipEntry(path, 'missing.bin')).toThrow(/missing\.bin/)
  })
})

describe('extractZipSync', () => {
  const SOURCE = noise(120_000)

  it('unpacks the whole tree: directories, STORE and DEFLATE entries, an empty file', () => {
    const path = zipFile(
      buildZip([
        { name: 'root/', data: Buffer.alloc(0) },
        { name: 'root/bin/', data: Buffer.alloc(0) },
        { name: 'root/bin/tool.exe', data: SOURCE, method: 8 },
        { name: 'root/lib/pkg/', data: Buffer.alloc(0) },
        { name: 'root/lib/pkg/index.js', data: TEXT },
        { name: 'root/lib/pkg/empty.dat', data: Buffer.alloc(0), method: 8 },
        { name: 'root/说明.md', data: TEXT, method: 8 },
      ]),
    )
    const dir = mkdtempSync(join(tmpdir(), 'ea-store-zip-'))
    dirs.push(dir)
    const dest = join(dir, 'out')
    const result = extractZipSync(path, dest)
    expect(result).toEqual({ files: 4, bytes: SOURCE.length + TEXT.length * 2 })
    expect(readFileSync(join(dest, 'root', 'bin', 'tool.exe')).equals(SOURCE)).toBe(true)
    expect(readFileSync(join(dest, 'root', 'lib', 'pkg', 'index.js'), 'utf8')).toBe(TEXT.toString())
    expect(existsSync(join(dest, 'root', 'lib', 'pkg', 'empty.dat'))).toBe(true)
    expect(existsSync(join(dest, 'root', '说明.md'))).toBe(true)
  })

  it('refuses the whole archive before writing anything when one entry could escape', () => {
    const path = zipFile(
      buildZip([
        { name: 'ok.txt', data: TEXT },
        { name: '../outside.txt', data: TEXT },
      ]),
    )
    const dir = mkdtempSync(join(tmpdir(), 'ea-store-zip-'))
    dirs.push(dir)
    const dest = join(dir, 'out')
    expect(() => extractZipSync(path, dest)).toThrow(/unsafe entry name.*outside\.txt/)
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(join(dir, 'outside.txt'))).toBe(false)
  })

  it('refuses symlinks and encrypted entries instead of silently turning them into files', () => {
    // 符号链接:unix 模式位里带 S_IFLNK(0o120000)
    const link = buildZip([{ name: 'root/link', data: Buffer.from('../../etc/passwd') }])
    link.writeUInt32LE((0o120777 << 16) >>> 0, link.length - 22 - 46 - 'root/link'.length + 38)
    const encrypted = buildZip([{ name: 'root/secret', data: TEXT, flags: 0x0801 }])
    const dir = mkdtempSync(join(tmpdir(), 'ea-store-zip-'))
    dirs.push(dir)
    const linkPath = join(dir, 'link.zip')
    const encryptedPath = join(dir, 'enc.zip')
    writeFileSync(linkPath, link)
    writeFileSync(encryptedPath, encrypted)
    expect(() => extractZipSync(linkPath, join(dir, 'a'))).toThrow(/symlink/)
    expect(() => extractZipSync(encryptedPath, join(dir, 'b'))).toThrow(/encrypted/)
    // 校验先于落盘:两个目标目录都没被创建
    expect(readdirSync(dir).sort()).toEqual(['enc.zip', 'link.zip'])
  })
})
