// =============================================================
// batch 77 — weixin 入站空 AES 密钥附件不得入队(密文当明文落盘)
// 缺陷: extractAttachmentsFromItems 只校验 enc(encrypt_query_param),
// 不校验密钥。消息带 enc 但缺 aeskey/aes_key 时附件仍入队;下载走 CDN
// 加密通道拿密文,media.ts 空密钥跳过解密 → AES 密文以 image.jpg 落盘
// 喂给模型/用户,无任何报错。契约: enc 存在而密钥空 → 附件拒绝。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  decodeWeixinMediaKey,
  extractAttachmentsFromItems,
} from '../../../src/main/services/channels/adapters/weixin/parsing'

describe('weixin extractAttachmentsFromItems — 空密钥守卫', () => {
  it('图片带 enc 但缺 aeskey/aes_key → 附件拒绝(不入队)', () => {
    const atts = extractAttachmentsFromItems([
      { type: 2, image_item: { media: { encrypt_query_param: 'enc-img' } } },
    ])
    expect(atts).toHaveLength(0)
  })

  it('文件带 enc 但缺 aes_key → 附件拒绝(不入队)', () => {
    const atts = extractAttachmentsFromItems([
      { type: 4, file_item: { file_name: 'a.pdf', media: { encrypt_query_param: 'enc-file' } } },
    ])
    expect(atts).toHaveLength(0)
  })

  it('图片 aeskey 为空串 → 附件拒绝', () => {
    const atts = extractAttachmentsFromItems([
      { type: 2, image_item: { aeskey: '', media: { encrypt_query_param: 'enc-img' } } },
    ])
    expect(atts).toHaveLength(0)
  })

  it('图片带合法 aeskey → 正常入队(回归锚)', () => {
    const atts = extractAttachmentsFromItems([
      {
        type: 2,
        image_item: {
          aeskey: '00112233445566778899aabbccddeeff',
          media: { encrypt_query_param: 'enc-img' },
        },
      },
    ])
    expect(atts).toHaveLength(1)
    expect(atts[0]?.kind).toBe('image')
    expect(decodeWeixinMediaKey(atts[0]!.fileKey)?.encryptQueryParam).toBe('enc-img')
  })

  it('文件带合法 aes_key → 正常入队(回归锚)', () => {
    const atts = extractAttachmentsFromItems([
      { type: 4, file_item: { file_name: 'a.pdf', media: { encrypt_query_param: 'enc-file', aes_key: 'abc' } } },
    ])
    expect(atts).toHaveLength(1)
    expect(atts[0]?.fileName).toBe('a.pdf')
  })

  it('无 enc 的附件仍拒绝(回归锚)', () => {
    const atts = extractAttachmentsFromItems([
      { type: 2, image_item: { aeskey: '00112233445566778899aabbccddeeff', media: {} } },
    ])
    expect(atts).toHaveLength(0)
  })
})