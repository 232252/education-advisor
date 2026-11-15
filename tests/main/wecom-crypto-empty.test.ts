// =============================================================
// batch 29 — 企微附件解密空密文守卫
// 附件 URL 返回 HTTP 200 空 body → encrypted 为空 Buffer,解密后
// padLen=undefined,三个比较均 false 通过校验,返回空 Buffer 落盘
// 0 字节文件却 ok:true,损坏附件当"成功"交给 Agent。
// 契约: 空密文必须抛错,不得静默返回空文件。
// =============================================================

import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptWecomFile } from '../../src/main/services/channels/adapters/wecom/crypto'

describe('decryptWecomFile — 空密文守卫', () => {
  it('空 Buffer 密文 → 抛错(原静默返回空文件)', () => {
    const key = randomBytes(32).toString('base64')
    expect(() => decryptWecomFile(Buffer.alloc(0), key)).toThrow()
  })
})