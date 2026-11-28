// =============================================================
// 测试夹具:手工拼 zip — 支持 DEFLATE、data descriptor、条目级 zip64 与 zip64 结束记录。
// 仓库自己的写入器 writeStoreZip 只产 STORE;要验证「读取器真的会解压」,
// 就得有一份按官方工具的形态(DEFLATE)拼出来的归档。
// =============================================================

import { crc32, deflateRawSync } from 'node:zlib'

export type ZipSpec = {
  name: string
  data: Buffer
  method?: number
  flags?: number
  crc?: number
  zip64?: boolean
  /** unix 权限位(写进外部属性的高 16 位);默认 0o755 */
  mode?: number
  /** 只加在本地头上的扩展字段(中央目录里没有它,数据起点因此顺延) */
  localExtra?: Buffer
}

export function buildZip(specs: ZipSpec[], { zip64Eocd = false, descriptor = false } = {}): Buffer {
  const parts: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const spec of specs) {
    const name = Buffer.from(spec.name, 'utf8')
    const method = spec.method ?? 0
    const data = method === 8 ? deflateRawSync(spec.data) : spec.data
    const crc = spec.crc ?? (crc32(spec.data) >>> 0)
    const extra = spec.localExtra ?? Buffer.alloc(0)
    const local = Buffer.alloc(30 + name.length + extra.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(spec.flags ?? 0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(descriptor ? 0 : data.length, 18)
    local.writeUInt32LE(descriptor ? 0 : spec.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(extra.length, 28)
    name.copy(local, 30)
    extra.copy(local, 30 + name.length)
    const central = Buffer.alloc(46 + name.length + (spec.zip64 ? 20 : 0))
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE((3 << 8) | 45, 4)
    central.writeUInt16LE(spec.flags ?? 0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(spec.zip64 ? 0xffffffff : data.length, 20)
    central.writeUInt32LE(spec.zip64 ? 0xffffffff : spec.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(spec.zip64 ? 20 : 0, 30)
    central.writeUInt32LE(((spec.mode ?? 0o755) << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    name.copy(central, 46)
    if (spec.zip64) {
      // zip64 扩展字段:未压缩大小、压缩大小(8 字节各一)
      central.writeUInt16LE(0x0001, 46 + name.length)
      central.writeUInt16LE(16, 48 + name.length)
      central.writeBigUInt64LE(BigInt(spec.data.length), 50 + name.length)
      central.writeBigUInt64LE(BigInt(data.length), 58 + name.length)
    }
    parts.push(local, data)
    centrals.push(central)
    offset += local.length + data.length
  }
  const central = Buffer.concat(centrals)
  const centralOffset = offset
  parts.push(central)
  if (zip64Eocd) {
    const record = Buffer.alloc(56)
    record.writeUInt32LE(0x06064b50, 0)
    record.writeBigUInt64LE(44n, 4)
    record.writeUInt16LE(45, 14)
    record.writeBigUInt64LE(BigInt(specs.length), 24)
    record.writeBigUInt64LE(BigInt(specs.length), 32)
    record.writeBigUInt64LE(BigInt(central.length), 40)
    record.writeBigUInt64LE(BigInt(centralOffset), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(centralOffset + central.length), 8)
    parts.push(record, locator)
  }
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(zip64Eocd ? 0xffff : specs.length, 10)
  eocd.writeUInt32LE(zip64Eocd ? 0xffffffff : central.length, 12)
  eocd.writeUInt32LE(zip64Eocd ? 0xffffffff : centralOffset, 16)
  parts.push(eocd)
  return Buffer.concat(parts)
}

/** 可压缩性差的伪随机字节(固定种子,测试可重复)。 */
export function noise(bytes: number): Buffer {
  const data = Buffer.alloc(bytes)
  let state = 0x9e3779b9
  for (let i = 0; i < bytes; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    data[i] = state >>> 24
  }
  return data
}
