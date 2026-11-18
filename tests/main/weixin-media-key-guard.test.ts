// batch 116 — decodeWeixinMediaKey 缺 aesKey/kind 守卫
// batch77 只堵了提取侧(!enc||!aesKey continue),历史落盘或畸形 fileKey
// 解出 aesKey:'' → media.ts 跳过解密,AES 密文以 image.jpg 落盘喂模型。
// 消费侧(附件重下载)仍放行。修复: decode 时校验 aesKey 非空+kind 合法。

import { describe, expect, it } from 'vitest'
import {
  decodeWeixinMediaKey,
  encodeWeixinMediaKey,
} from '../../src/main/services/channels/adapters/weixin/parsing'

describe('decodeWeixinMediaKey — 完整性守卫', () => {
  it('aesKey 空串返回 null(缺陷形态: 放行致密文落盘)', () => {
    const key = encodeWeixinMediaKey({
      kind: 'image',
      encryptQueryParam: 'enc-param',
      aesKey: '',
      fileName: 'a.jpg',
    })
    expect(decodeWeixinMediaKey(key)).toBeNull()
  })

  it('kind 非法返回 null', () => {
    const key = encodeWeixinMediaKey({
      kind: 'video' as never,
      encryptQueryParam: 'enc-param',
      aesKey: 'abcd',
      fileName: 'a.jpg',
    })
    expect(decodeWeixinMediaKey(key)).toBeNull()
  })

  it('encryptQueryParam 空仍拒绝(回归锚)', () => {
    const key = encodeWeixinMediaKey({
      kind: 'image',
      encryptQueryParam: '',
      aesKey: 'abcd',
      fileName: 'a.jpg',
    })
    expect(decodeWeixinMediaKey(key)).toBeNull()
  })

  it('完整元数据照常解码(回归锚)', () => {
    const meta = {
      kind: 'file' as const,
      encryptQueryParam: 'enc-param',
      aesKey: 'abcd1234',
      fileName: '名册.xlsx',
    }
    expect(decodeWeixinMediaKey(encodeWeixinMediaKey(meta))).toEqual(meta)
  })

  it('非 wxmedia 前缀返回 null(回归锚)', () => {
    expect(decodeWeixinMediaKey('other:xyz')).toBeNull()
  })
})