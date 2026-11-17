// =============================================================
// batch 89 — TLS 复用必须校验私钥与证书配对
// 缺陷: isUsablePair 只验各自可解析+有效期,key A + cert B 混配
// 通过校验被复用,HTTPS 网关握手必败,局域网 WebUI 不可达。
// 契约: 交叉组合触发重新生成;配对正确的继续复用。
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
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ea-tls-match-'))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
})

describe('ensureWebUiTls — 私钥/证书配对守卫', () => {
  it('key A + cert B 混配触发重新生成', async () => {
    const dir = tmpDir()
    const a = await selfsigned.generate([{ name: 'commonName', value: 'pair-a' }], {
      keySize: 2048,
      algorithm: 'sha256',
    })
    const b = await selfsigned.generate([{ name: 'commonName', value: 'pair-b' }], {
      keySize: 2048,
      algorithm: 'sha256',
    })
    // 交叉写入: A 的私钥 + B 的证书(各自合法但不配对)
    fs.writeFileSync(path.join(dir, 'key.pem'), a.private)
    fs.writeFileSync(path.join(dir, 'cert.pem'), b.cert)
    const mismatchedFp = new X509Certificate(b.cert).fingerprint256.replace(/:/g, '').toLowerCase()

    const material = await ensureWebUiTls(dir)
    expect(material.fingerprintSha256).not.toBe(mismatchedFp)
    // 重新生成的材料必须自洽(证书公钥与私钥配对)
    const { createPrivateKey, createPublicKey } = await import('node:crypto')
    const pubFromKey = createPublicKey(createPrivateKey(material.key))
      .export({ type: 'spki', format: 'pem' })
      .toString()
    const pubFromCert = new X509Certificate(material.cert).publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString()
    expect(pubFromKey).toBe(pubFromCert)
  }, 120000)

  it('配对正确的证书对继续复用(回归锚)', async () => {
    const dir = tmpDir()
    const first = await ensureWebUiTls(dir)
    const second = await ensureWebUiTls(dir)
    expect(second.fingerprintSha256).toBe(first.fingerprintSha256)
  }, 120000)
})
