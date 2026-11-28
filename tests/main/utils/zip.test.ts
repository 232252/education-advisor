// =============================================================
// zip 工具测试 — 打包/解包 round-trip / 条目名安全校验 / 损坏包拒绝
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { crc32 as zlibCrc32 } from 'node:zlib'
import { deflateRawSync } from 'node:zlib'
import {
  createCrc32,
  createZip,
  isSafeEntryName,
  parseCentralEntry,
  readZipBuffer,
  readZipFile,
} from '../../../src/main/utils/zip'
import { buildZip } from '../helpers/zip-fixture'

describe('isSafeEntryName', () => {
  it.each([
    ['settings.json', true],
    ['eaa-data/entities/entities.json', true],
    ['a/b/c.txt', true],
    // 绝对路径 / 穿越 / 盘符 / 反斜杠 / 空段 全部拒绝
    ['/etc/passwd', false],
    ['C:/evil.txt', false],
    ['C:\\evil.txt', false],
    ['../escape.txt', false],
    ['a/../../escape.txt', false],
    ['a//b.txt', false],
    ['a/./b.txt', false],
    ['./b.txt', false],
    ['', false],
    ['a\0b', false],
  ])('isSafeEntryName(%j) → %s', (name, expected) => {
    expect(isSafeEntryName(name)).toBe(expected)
  })
})

describe('createZip / readZipBuffer round-trip', () => {
  it('常规文本 + 二进制 + 空文件', () => {
    const entries = [
      { name: 'settings.json', data: Buffer.from('{"theme":"dark"}', 'utf-8') },
      { name: 'workstation.db', data: Buffer.from([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x00, 0xff]) },
      { name: 'empty.txt', data: Buffer.alloc(0) },
    ]
    const zip = createZip(entries)
    const out = readZipBuffer(zip)
    expect(out.map((e) => e.name)).toEqual(['settings.json', 'workstation.db', 'empty.txt'])
    expect(out[0].data.toString('utf-8')).toBe('{"theme":"dark"}')
    expect([...out[1].data]).toEqual([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x00, 0xff])
    expect(out[2].data.length).toBe(0)
  })

  it('中文文件名(UTF-8 flag) round-trip', () => {
    const entries = [
      { name: 'eaa-data/entities/学生名单.json', data: Buffer.from('张三', 'utf-8') },
      { name: 'eaa-data/events/事件日志.jsonl', data: Buffer.from('事件1\n事件2\n', 'utf-8') },
    ]
    const out = readZipBuffer(createZip(entries))
    expect(out[0].name).toBe('eaa-data/entities/学生名单.json')
    expect(out[0].data.toString('utf-8')).toBe('张三')
    expect(out[1].name).toBe('eaa-data/events/事件日志.jsonl')
  })

  it('不可压缩数据(store 回退) round-trip', () => {
    // 已压缩数据 deflate 无收益,应走 store 分支
    const random = Buffer.alloc(64 * 1024)
    for (let i = 0; i < random.length; i++) random[i] = (i * 7 + 13) & 0xff
    const out = readZipBuffer(createZip([{ name: 'blob.bin', data: random }]))
    expect(out[0].data.equals(random)).toBe(true)
  })

  it('大量条目 round-trip', () => {
    const entries = Array.from({ length: 200 }, (_, i) => ({
      name: `eaa-data/events/log-${String(i).padStart(3, '0')}.jsonl`,
      data: Buffer.from(`entry-${i}`, 'utf-8'),
    }))
    const out = readZipBuffer(createZip(entries))
    expect(out.length).toBe(200)
    expect(out[199].data.toString('utf-8')).toBe('entry-199')
  })

  it('读取 zip 文件(readZipFile)', async () => {
    const tmp = path.join(fileTmpDir(), `zip-test-${Date.now()}.zip`)
    try {
      const zip = createZip([{ name: 'a.txt', data: Buffer.from('hello zip', 'utf-8') }])
      await fsp.writeFile(tmp, zip)
      const out = await readZipFile(tmp)
      expect(out[0].data.toString('utf-8')).toBe('hello zip')
    } finally {
      await fsp.rm(tmp, { force: true })
    }
  })
})

describe('损坏/恶意 zip 拒绝', () => {
  it('非 zip 数据(EOCD 找不到)抛错', () => {
    const garbage = Buffer.from('this is not a zip file at all'.repeat(10), 'utf-8')
    expect(() => readZipBuffer(garbage)).toThrow('EOCD not found')
  })

  it('截断的 zip 抛错', () => {
    const zip = createZip([{ name: 'a.txt', data: Buffer.from('data', 'utf-8') }])
    const truncated = zip.subarray(0, Math.floor(zip.length / 2))
    expect(() => readZipBuffer(truncated)).toThrow()
  })

  it('篡改数据(CRC 校验失败)抛错', () => {
    const zip = createZip([{ name: 'a.txt', data: Buffer.from('original data', 'utf-8') }])
    // 找到 local header 之后的数据区开头并改一个字节
    const nameLen = zip.readUInt16LE(26)
    const dataStart = 30 + nameLen
    zip[dataStart] ^= 0xff
    expect(() => readZipBuffer(zip)).toThrow('CRC mismatch')
  })

  // 防呆: 条目名长度越界时旧实现 toString 静默截断,可能把恶意名截成合法名绕过校验。
  it('条目名长度越界(超出缓冲)抛错,不静默截断', () => {
    const zip = createZip([{ name: 'a.txt', data: Buffer.from('data', 'utf-8') }])
    // 定位 central directory 签名,把 nameLen 改成超大值
    const cdPos = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    expect(cdPos).toBeGreaterThan(0)
    zip.writeUInt16LE(0xffff, cdPos + 28)
    expect(() => readZipBuffer(zip)).toThrow(/name out of range/)
  })

  // 防呆: 解压无输出上限,恶意备份包(zip bomb)可致 OOM。
  // 声明 usize 超上限的条目必须在解压前被拒绝。
  it('声明解压尺寸超上限的条目被拒绝(防 zip bomb)', () => {
    const small = Buffer.from('hello', 'utf-8')
    const compressed = deflateRawSync(small)
    // 手工构造一个 central+local 完整、但 usize 声明为 2GB 的条目
    const name = Buffer.from('bomb.txt', 'utf-8')
    const hugeUsize = 2 * 1024 * 1024 * 1024 // 2GB,远超 512MB 上限
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version
    local.writeUInt16LE(0x0800, 6) // UTF-8 flag
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt32LE(0, 14) // crc(解压前不校验)
    local.writeUInt32LE(compressed.length, 18) // csize
    local.writeUInt32LE(hugeUsize, 22) // usize
    local.writeUInt16LE(name.length, 26)
    const localHeader = Buffer.concat([local, name, compressed])
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(0, 16) // crc
    central.writeUInt32LE(compressed.length, 20) // csize
    central.writeUInt32LE(hugeUsize, 24) // usize
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(0, 42) // localOffset
    const centralDir = Buffer.concat([central, name])
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(1, 8) // entryCount
    eocd.writeUInt16LE(1, 10)
    eocd.writeUInt32LE(centralDir.length, 12)
    eocd.writeUInt32LE(localHeader.length, 16)
    const zip = Buffer.concat([localHeader, centralDir, eocd])
    expect(() => readZipBuffer(zip)).toThrow(/too large/)
  })

  // 防呆: 单条目有 512MB 上限,但条目总量无上限 —
  // 3 个 400MB 条目(每个都合法)合计 1.2GB 全量驻留内存,恶意备份包可 OOM。
  it('条目解压总量超上限被拒绝(多条目合计炸弹)', () => {
    const chunk = Buffer.alloc(400 * 1024 * 1024) // 全零,deflate 后极小
    const zip = createZip([
      { name: 'eaa-data/a.bin', data: chunk },
      { name: 'eaa-data/b.bin', data: chunk },
      { name: 'eaa-data/c.bin', data: chunk },
    ])
    expect(() => readZipBuffer(zip)).toThrow(/total.*too large|too large.*total/i)
  })

  it('总量在上限内的多条目正常读取', () => {
    const chunk = Buffer.alloc(1024 * 1024)
    const out = readZipBuffer(
      createZip([
        { name: 'eaa-data/a.bin', data: chunk },
        { name: 'eaa-data/b.bin', data: chunk },
      ]),
    )
    expect(out).toHaveLength(2)
  })
})

describe('createCrc32 / parseCentralEntry（内存读取与磁盘解压共用的两块）', () => {
  it('流式 CRC-32 与一次性结果一致,与切块方式无关', () => {
    const data = Buffer.alloc(300_000)
    let state = 0x9e3779b9
    for (let i = 0; i < data.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      data[i] = state >>> 24
    }
    const expected = zlibCrc32(data) >>> 0
    for (const size of [1, 7, 1000, 64 * 1024, 1 << 20]) {
      const crc = createCrc32()
      for (let at = 0; at < data.length; at += size) crc.update(data.subarray(at, at + size))
      expect(crc.digest(), '块大小 ' + size).toBe(expected)
    }
    expect(createCrc32().digest()).toBe(0)
  })

  /** buildZip 产出的归档里,中央目录的起点(EOCD 偏移 16 处)。 */
  function centralOf(zip: Buffer): { central: Buffer; offset: number } {
    const offset = zip.readUInt32LE(zip.length - 22 + 16)
    const size = zip.readUInt32LE(zip.length - 22 + 12)
    return { central: zip.subarray(offset, offset + size), offset }
  }

  it('经典条目:名称、方法、CRC、大小、偏移、权限位', () => {
    const data = Buffer.from('hello')
    const zip = buildZip([{ name: 'a.bin', data, mode: 0o640 }])
    const { central, offset } = centralOf(zip)
    const { entry, next } = parseCentralEntry(central, 0, 0)
    expect(entry).toEqual({
      name: 'a.bin',
      flags: 0x0800,
      method: 0,
      crc: zlibCrc32(data) >>> 0,
      compressedSize: 5,
      uncompressedSize: 5,
      localOffset: 0,
      mode: 0o640,
    })
    expect(next).toBe(central.length)
    // next 指向的地方必须正是 EOCD:偏移链对得上
    expect(zip.readUInt32LE(offset + next)).toBe(0x06054b50)
  })

  it('条目级 zip64:未压缩大小与压缩大小的顺序不能反', () => {
    const text = Buffer.from('console.log("x")'.repeat(4000))
    const zip = buildZip([{ name: 'bin/node', data: text, method: 8, zip64: true }])
    const { entry } = parseCentralEntry(centralOf(zip).central, 0, 0)
    expect(entry.uncompressedSize).toBe(text.length)
    expect(entry.compressedSize).toBeLessThan(text.length / 4)
  })

  it('签名不对 / 名称越界 / zip64 缺值时抛错', () => {
    expect(() => parseCentralEntry(Buffer.alloc(46), 0, 3)).toThrow('bad central directory entry #3')
    const zip = buildZip([
      { name: 'a', data: Buffer.from('x') },
      { name: 'truncated-name.bin', data: Buffer.from('y') },
    ])
    const { central } = centralOf(zip)
    const second = parseCentralEntry(central, 0, 0).next
    expect(() => parseCentralEntry(central.subarray(0, second + 50), second, 1)).toThrow('entry name out of range #1')
    // 固定槽位是占位符,扩展字段里却没有对应值
    const lying = Buffer.from(central.subarray(0, 46 + 1))
    lying.writeUInt32LE(0xffffffff, 20)
    expect(() => parseCentralEntry(lying, 0, 0)).toThrow('zip64 extra field is missing a value #0')
  })
})
