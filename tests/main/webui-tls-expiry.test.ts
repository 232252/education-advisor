// =============================================================
// batch 48 — ensureWebUiTls 复用过期自签证书
// isUsablePair 只查 PEM 可解析+指纹,不查有效期 → 365 天到期后
// 持久化证书仍被复用,HTTPS 网关永远出示过期证书,浏览器拒绝。
// 契约: 过期证书对触发重新生成;有效证书对继续复用。
// =============================================================

import { X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import selfsigned from 'selfsigned'
import { ensureWebUiTls } from '../../src/main/services/webui/tls'

const dirs: string[] = []
function tmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ea-tls-expiry-'))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
})

describe('ensureWebUiTls — 有效期守卫', () => {
  it('过期证书对触发重新生成', async () => {
    const dir = tmpDir()
    // selfsigned v5 忽略负数 days,须用显式日期构造过期证书
    const expired = await selfsigned.generate([{ name: 'commonName', value: 'expired-test' }], {
      notBeforeDate: new Date(Date.now() - 400 * 24 * 3600 * 1000),
      notAfterDate: new Date(Date.now() - 35 * 24 * 3600 * 1000),
      keySize: 2048,
      algorithm: 'sha256',
    })
    fs.writeFileSync(path.join(dir, 'key.pem'), expired.private)
    fs.writeFileSync(path.join(dir, 'cert.pem'), expired.cert)
    const oldFp = new X509Certificate(expired.cert).fingerprint256

    const material = await ensureWebUiTls(dir)
    expect(material.fingerprintSha256).not.toBe(oldFp.replace(/:/g, '').toLowerCase())
    expect(new Date(new X509Certificate(material.cert).validTo).getTime()).toBeGreaterThan(
      Date.now(),
    )
  }, 60000)

  it('有效证书对继续复用(不重新生成)', async () => {
    const dir = tmpDir()
    const first = await ensureWebUiTls(dir)
    const second = await ensureWebUiTls(dir)
    expect(second.fingerprintSha256).toBe(first.fingerprintSha256)
  }, 60000)
})