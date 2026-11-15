// =============================================================
// batch 48 — parseAesKey base64(hex) 形态死分支
// 32 个 hex 字符经 base64 解码得 32 字节,先命中 length===32 直接返回
// (当成 AES-256 原始密钥),hex 再解码分支永不可达 → 正确形态的
// AES-128 密钥被当 256 位用,媒体解密失败/乱码。
// 契约: base64(32位hex文本) 必须解析为 16 字节密钥且往返解密成功。
// =============================================================

import { createCipheriv } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { aesEcbDecrypt, parseAesKey } from '../../src/main/services/channels/adapters/weixin/media-crypto'

const HEX32 = '00112233445566778899aabbccddeeff'

describe('parseAesKey — 密钥形态', () => {
  it('base64(32位hex文本) 解析为 16 字节 AES-128 密钥', () => {
    const keyB64 = Buffer.from(HEX32, 'utf8').toString('base64')
    const key = parseAesKey(keyB64)
    expect(key.length).toBe(16)
    expect(key.equals(Buffer.from(HEX32, 'hex'))).toBe(true)
  })

  it('base64(hex) 密钥加密的媒体可正确解密(往返)', () => {
    const rawKey = Buffer.from(HEX32, 'hex')
    const keyB64 = Buffer.from(HEX32, 'utf8').toString('base64')
    const plain = Buffer.from('hello weixin media', 'utf8')
    const pad = 16 - (plain.length % 16)
    const padded = Buffer.concat([plain, Buffer.alloc(pad, pad)])
    const cipher = createCipheriv('aes-128-ecb', rawKey, null)
    cipher.setAutoPadding(false)
    const encrypted = Buffer.concat([cipher.update(padded), cipher.final()])
    expect(aesEcbDecrypt(encrypted, keyB64).equals(plain)).toBe(true)
  })

  it('既有形态不受影响: 裸 hex / base64(raw16) / base64(raw32非hex)', () => {
    expect(parseAesKey(HEX32).length).toBe(16)
    const raw16 = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex')
    expect(parseAesKey(raw16.toString('base64')).equals(raw16)).toBe(true)
    // 32 字节全 'a'(0x61) 的 base64: 解码后是合法 hex 文本,按 hex 再解码为 16 字节
    const raw32 = Buffer.alloc(32, 0x61)
    expect(parseAesKey(raw32.toString('base64')).length).toBe(16)
  })
})