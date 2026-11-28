// =============================================================
// zip 整包解压(运行时)—— 首启解 dsh 运行时 / 首次转 PDF 解 office 组件
//
// 缺陷形态:这两处此前用 extract-zip。它底下的 yauzl 2.10.0 在 Node 26 上解 DEFLATE 条目
// 时不出数据,进程以「unsettled top-level await」退出(Node 22 / 24 正常)。应用今天跑在
// Electron 内置的 Node 24 上所以没事;而现有测试用的都是 STORE 夹具,盖不住。
//
// 契约:
//   - DEFLATE / STORE、目录条目、空文件、zip64、data descriptor、本地头扩展字段都能解;
//   - 逐条目流式解压并核对大小与 CRC-32,坏条目不留半份文件;
//   - 条目名越界 / 符号链接 / 加密 / 未知压缩法 → 在动目标目录之前整体拒绝;
//   - 源归档的文件句柄打开一次、用完关闭(出错路径也一样)。
// =============================================================

import fsp from 'node:fs/promises'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractZipTo } from '../../src/main/utils/zip-extract'
import { buildZip, noise, type ZipSpec } from './helpers/zip-fixture'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

/** 写好归档并给出同目录下的目标路径 out/。 */
async function fixture(specs: ZipSpec[], options: Parameters<typeof buildZip>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ea-zip-extract-'))
  dirs.push(dir)
  const zipPath = join(dir, 'archive.zip')
  writeFileSync(zipPath, buildZip(specs, options))
  return { zipPath, dest: join(dir, 'out'), dir }
}

const TEXT = Buffer.from('console.log("hello")\n'.repeat(300))
const SOURCE = noise(300_000)
// 5 MiB 可压缩数据:跨很多个 64KiB 读块,核对的是「流式累加」的 CRC,不是一次算完的
const BIG = Buffer.alloc(5 * 1024 * 1024)
for (let i = 0; i < BIG.length; i++) BIG[i] = (i * 31 + (i >> 13)) & 0xff

function listing(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full, `${rel}${name}/`)
      else out.push(`${rel}${name}`)
    }
  }
  walk(root, '')
  return out
}

describe('extractZipTo', () => {
  it('unpacks a DEFLATE archive: directories, an empty file, data descriptors, STORE and UTF-8 names', async () => {
    const { zipPath, dest } = await fixture([
      { name: 'root/', data: Buffer.alloc(0) },
      { name: 'root/bin/', data: Buffer.alloc(0) },
      { name: 'root/bin/tool.exe', data: SOURCE, method: 8 },
      { name: 'root/lib/pkg/', data: Buffer.alloc(0) },
      { name: 'root/lib/pkg/index.js', data: TEXT, method: 8, flags: 0x0808 },
      { name: 'root/lib/pkg/empty.dat', data: Buffer.alloc(0), method: 8 },
      { name: 'root/说明.md', data: TEXT },
    ])
    const result = await extractZipTo(zipPath, dest)
    expect(result).toEqual({ files: 4, bytes: SOURCE.length + TEXT.length * 2 })
    expect(listing(dest)).toEqual([
      'root/bin/tool.exe',
      'root/lib/pkg/empty.dat',
      'root/lib/pkg/index.js',
      'root/说明.md',
    ])
    expect(readFileSync(join(dest, 'root/bin/tool.exe')).equals(SOURCE)).toBe(true)
    expect(readFileSync(join(dest, 'root/lib/pkg/index.js'), 'utf8')).toBe(TEXT.toString())
    expect(statSync(join(dest, 'root/lib/pkg/empty.dat')).size).toBe(0)
    expect(readFileSync(join(dest, 'root/说明.md'), 'utf8')).toBe(TEXT.toString())
  })

  it('streams a multi-megabyte entry and verifies its CRC over all chunks', async () => {
    const { zipPath, dest } = await fixture([
      { name: 'big.bin', data: BIG, method: 8 },
      { name: 'tail.txt', data: TEXT, method: 8 },
    ])
    const result = await extractZipTo(zipPath, dest)
    expect(result).toEqual({ files: 2, bytes: BIG.length + TEXT.length })
    expect(readFileSync(join(dest, 'big.bin')).equals(BIG)).toBe(true)
  })

  it('reads a zip64 end record and zip64 extra fields, and a local-only extra field', async () => {
    const { zipPath, dest } = await fixture(
      [
        { name: 'small.txt', data: TEXT },
        { name: 'bin/node', data: SOURCE, method: 8, zip64: true },
        { name: 'extra.bin', data: SOURCE, method: 8, localExtra: Buffer.from([0x5a, 0x5a, 0x04, 0x00, 1, 2, 3, 4]) },
      ],
      { zip64Eocd: true },
    )
    await extractZipTo(zipPath, dest)
    expect(readFileSync(join(dest, 'bin/node')).equals(SOURCE)).toBe(true)
    expect(readFileSync(join(dest, 'extra.bin')).equals(SOURCE)).toBe(true)
    expect(readFileSync(join(dest, 'small.txt'), 'utf8')).toBe(TEXT.toString())
  })

  it('rejects an entry that fails its CRC and does not leave the broken file behind', async () => {
    const { zipPath, dest } = await fixture([
      { name: 'good.txt', data: TEXT, method: 8 },
      { name: 'bad.bin', data: SOURCE, method: 8, crc: 0xdeadbeef },
    ])
    await expect(extractZipTo(zipPath, dest)).rejects.toThrow(/CRC-32.*bad\.bin/)
    expect(existsSync(join(dest, 'bad.bin'))).toBe(false)
    // 前面的好条目已经落盘:调用方是在全新的暂存目录里解,失败后整目录删除
    expect(readFileSync(join(dest, 'good.txt'), 'utf8')).toBe(TEXT.toString())
  })

  it('rejects an entry whose inflated size differs from the directory', async () => {
    const { zipPath, dest } = await fixture([{ name: 'lying.bin', data: TEXT, method: 8 }])
    // 中央目录里未压缩大小少写 1
    const bytes = readFileSync(zipPath)
    bytes.writeUInt32LE(TEXT.length - 1, bytes.length - 22 - 46 - 'lying.bin'.length + 24)
    writeFileSync(zipPath, bytes)
    await expect(extractZipTo(zipPath, dest)).rejects.toThrow(/size.*lying\.bin/)
    expect(existsSync(join(dest, 'lying.bin'))).toBe(false)
  })

  it('refuses the whole archive before touching the destination when one entry name escapes', async () => {
    for (const name of ['../outside.txt', '/absolute.txt', 'C:/drive.txt', 'root/../../up.txt', 'root\\back.txt']) {
      const { zipPath, dest, dir } = await fixture([
        { name: 'ok.txt', data: TEXT },
        { name, data: TEXT },
      ])
      await expect(extractZipTo(zipPath, dest), name).rejects.toThrow(/unsafe entry name/)
      expect(existsSync(dest), name).toBe(false)
      expect(listing(dir)).toEqual(['archive.zip'])
    }
  })

  it('refuses symlinks, encrypted entries and unknown compression methods', async () => {
    const symlink = await fixture([{ name: 'root/link', data: Buffer.from('../../etc/passwd'), mode: 0o120777 }])
    await expect(extractZipTo(symlink.zipPath, symlink.dest)).rejects.toThrow(/symlink.*root\/link/)
    const encrypted = await fixture([{ name: 'root/secret', data: TEXT, flags: 0x0801 }])
    await expect(extractZipTo(encrypted.zipPath, encrypted.dest)).rejects.toThrow(/encrypted.*root\/secret/)
    const exotic = await fixture([{ name: 'root/lzma.bin', data: TEXT, method: 14 }])
    await expect(extractZipTo(exotic.zipPath, exotic.dest)).rejects.toThrow(/compression method.*lzma/)
    for (const { dest } of [symlink, encrypted, exotic]) expect(existsSync(dest)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('keeps the unix permission bits of each entry', async () => {
    const { zipPath, dest } = await fixture([
      { name: 'bin/run.sh', data: TEXT, mode: 0o755 },
      { name: 'notes.txt', data: TEXT, mode: 0o644 },
    ])
    await extractZipTo(zipPath, dest)
    expect(statSync(join(dest, 'bin/run.sh')).mode & 0o777).toBe(0o755)
    expect(statSync(join(dest, 'notes.txt')).mode & 0o777).toBe(0o644)
  })

  it('opens the archive once and closes it afterwards, on success and on failure', async () => {
    const opened: string[] = []
    const closed: string[] = []
    const realOpen = fsp.open.bind(fsp)
    vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await realOpen(...args)
      opened.push(String(args[0]))
      const realClose = handle.close.bind(handle)
      handle.close = async () => {
        closed.push(String(args[0]))
        return realClose()
      }
      return handle
    })
    const good = await fixture([{ name: 'a.txt', data: TEXT, method: 8 }])
    await extractZipTo(good.zipPath, good.dest)
    const bad = await fixture([{ name: 'bad.bin', data: SOURCE, method: 8, crc: 1 }])
    await expect(extractZipTo(bad.zipPath, bad.dest)).rejects.toThrow(/CRC-32/)
    expect(opened).toEqual([good.zipPath, bad.zipPath])
    expect(closed).toEqual(opened)
  })

  it('entries above the in-memory limit are streamed, with the same size and CRC checks', async () => {
    // 把门槛压到 8 KiB:小条目走内存快路径,其余走流式,两条路径在同一份归档里都要对
    const bigDeflated = noise(200_000)
    const { zipPath, dest } = await fixture([
      { name: 'small.txt', data: TEXT, method: 8 },
      { name: 'big-store.bin', data: SOURCE },
      { name: 'big-deflate.bin', data: bigDeflated, method: 8 },
      { name: 'small-again.txt', data: TEXT },
    ])
    const result = await extractZipTo(zipPath, dest, { smallEntryBytes: 8192 })
    expect(result.bytes).toBe(TEXT.length * 2 + SOURCE.length + bigDeflated.length)
    expect(readFileSync(join(dest, 'big-store.bin')).equals(SOURCE)).toBe(true)
    expect(readFileSync(join(dest, 'big-deflate.bin')).equals(bigDeflated)).toBe(true)
    expect(readFileSync(join(dest, 'small-again.txt'), 'utf8')).toBe(TEXT.toString())
    expect(readFileSync(join(dest, 'small.txt'), 'utf8')).toBe(TEXT.toString())
  })

  it('a streamed entry that fails its CRC is rejected and leaves no file', async () => {
    const { zipPath, dest } = await fixture([{ name: 'big.bin', data: SOURCE, crc: 0x12345678 }])
    await expect(extractZipTo(zipPath, dest, { smallEntryBytes: 1024 })).rejects.toThrow(/CRC-32.*big\.bin/)
    expect(existsSync(join(dest, 'big.bin'))).toBe(false)
  })

  it('handles archives whose entries interleave directories', async () => {
    const { zipPath, dest } = await fixture([
      { name: 'a/x.txt', data: TEXT },
      { name: 'b/y.txt', data: TEXT },
      { name: 'a/z.txt', data: TEXT, method: 8 },
      { name: 'b/', data: Buffer.alloc(0) },
      { name: 'b/w/deep.txt', data: TEXT },
    ])
    await extractZipTo(zipPath, dest)
    expect(listing(dest)).toEqual(['a/x.txt', 'a/z.txt', 'b/w/deep.txt', 'b/y.txt'])
  })
})
