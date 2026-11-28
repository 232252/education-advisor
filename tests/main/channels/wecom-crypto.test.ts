// =============================================================
// 企微附件 AES 解密 — 加解密往返与防篡改锚定:
//   AES-256-CBC / key=base64(aeskey) / IV=key前16字节 /
//   PKCS#7 按 32 字节块手工填充(Node 默认 padding 会 bad decrypt)
// =============================================================

import { createCipheriv, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { decryptWecomFile } from '../../../src/main/services/channels/adapters/wecom/crypto'

/** 官方 SDK 同款加密(镜像实现,用于往返验证) */
function encryptWecomFile(plain: Buffer, aesKeyBase64: string): Buffer {
  const key = Buffer.from(aesKeyBase64, 'base64')
  const iv = key.subarray(0, 16)
  const cipher = createCipheriv('aes-256-cbc', key, iv)
  cipher.setAutoPadding(false)
  // PKCS#7 32 字节块填充(至少 1 字节,最多 32 字节整块)
  const padLen = 32 - (plain.length % 32)
  const padded = Buffer.concat([plain, Buffer.alloc(padLen, padLen)])
  return Buffer.concat([cipher.update(padded), cipher.final()])
}

function makeKey(): string {
  return randomBytes(32).toString('base64')
}

describe('decryptWecomFile', () => {
  it('加解密往返(空串/短文本/跨块长文本/整块对齐)', () => {
    const key = makeKey()
    const cases = [
      Buffer.from(''),
      Buffer.from('成绩单.csv'),
      Buffer.from('x'.repeat(31)), // 31 字节 → pad 1
      Buffer.from('y'.repeat(32)), // 32 字节 → pad 整块 32
      Buffer.from('z'.repeat(1024)),
    ]
    for (const plain of cases) {
      expect(decryptWecomFile(encryptWecomFile(plain, key), key).equals(plain)).toBe(true)
    }
  })

  it('aeskey 解码后非 32 字节 → 抛错', () => {
    expect(() => decryptWecomFile(Buffer.alloc(32), Buffer.from('short').toString('base64'))).toThrow(
      /长度非法/,
    )
  })

  // batch193: 原两条"篡改一个字节 → 必须抛错"的断言是 ~0.8%/次 的随机测试:
  // AES-CBC 无完整性校验,篡改密文块后解密结果是随机的,末字节恰好构成合法
  // PKCS#7(概率≈1/256)时不会抛错 —— 全量并行跑测时偶发红灯(本轮实测踩到)。
  // 改为确定性构造:直接加密「已带非法填充」的明文块,让校验器必然拒绝;
  // 篡改用例则改为不变量「要么抛错、要么绝不等于原明文」。
  it('非法填充值(末字节 0) → 抛错(确定性构造)', () => {
    const key = makeKey()
    const k = Buffer.from(key, 'base64')
    const cipher = createCipheriv('aes-256-cbc', k, k.subarray(0, 16))
    cipher.setAutoPadding(false)
    const badBlock = Buffer.alloc(32, 0) // 末字节 0x00 不是合法填充长度(1..32)
    const enc = Buffer.concat([cipher.update(badBlock), cipher.final()])
    expect(() => decryptWecomFile(enc, key)).toThrow(/PKCS#7/)
  })

  it('填充字节不一致(末字节 3 但前一字节不是 3) → 抛错(确定性构造)', () => {
    const key = makeKey()
    const k = Buffer.from(key, 'base64')
    const cipher = createCipheriv('aes-256-cbc', k, k.subarray(0, 16))
    cipher.setAutoPadding(false)
    // 末字节 3 → 校验最后 3 字节都应为 3;把 index 29 设为 0 → 必然不一致
    const block = Buffer.alloc(32, 0)
    block[31] = 3
    const enc = Buffer.concat([cipher.update(block), cipher.final()])
    expect(() => decryptWecomFile(enc, key)).toThrow(/PKCS#7/)
  })

  it('密文篡改:要么抛错,要么解出的内容与原明文不同(绝不静默返回原文)', () => {
    const key = makeKey()
    const plain = Buffer.from('secret-report')
    const enc = encryptWecomFile(plain, key)
    enc[5] = (enc[5] + 1) % 256
    let out: Buffer | null = null
    try {
      out = decryptWecomFile(enc, key)
    } catch (err) {
      expect(String(err)).toMatch(/PKCS#7|bad decrypt|填充/)
    }
    if (out) expect(out.equals(plain)).toBe(false)
  })
})
