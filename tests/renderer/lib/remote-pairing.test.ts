// =============================================================
// remote-pairing — 远程配对二维码的编码
// 二维码必须是手机相机能直接打开的链接:配对页 pair.js 从地址 fragment 里读载荷。
// =============================================================

import { describe, expect, it } from 'vitest'
import type { RemoteAccessStatus } from '@shared/remote-protocol'
import { pairingPageUrl, pairingQrValue } from '../../../src/renderer/lib/remote-pairing'

const pairing = {
  v: 1,
  relay: 'https://ea.qdzwwqd.top',
  deviceId: 'device-1',
  pub: 'pub',
  eph: 'eph',
  sig: 'sig',
  code: 'secret',
  exp: 1999999999,
}

function status(partial: Partial<RemoteAccessStatus> = {}): RemoteAccessStatus {
  return {
    enabled: true,
    state: 'pairing',
    relayUrl: 'https://ea.qdzwwqd.top',
    deviceId: 'device-1',
    pairing,
    pairingExpiresAt: Date.now() + 60_000,
    controllerEpoch: null,
    connectionMode: 'p2p',
    error: null,
    ...partial,
  }
}

function decodeFragment(url: string): unknown {
  const { hash } = new URL(url)
  return JSON.parse(Buffer.from(hash.slice(1), 'base64url').toString('utf8'))
}

describe('remote-pairing', () => {
  it('二维码内容是 <中继>/pair#<base64url(JSON)>，手机相机能直接打开配对页', () => {
    const url = pairingPageUrl(pairing)
    expect(url.startsWith('https://ea.qdzwwqd.top/pair#')).toBe(true)
    const fragment = new URL(url).hash.slice(1)
    expect(fragment).not.toMatch(/[=+/]/)
    expect(decodeFragment(url)).toEqual(pairing)
  })

  it('状态里有未过期的配对载荷时给出链接；没有或已过期时为 null', () => {
    const now = Date.now()
    expect(pairingQrValue(status(), now)).toMatch(/^https:\/\/ea\.qdzwwqd\.top\/pair#/)
    expect(pairingQrValue(status({ pairing: null, pairingExpiresAt: null }), now)).toBeNull()
    expect(pairingQrValue(status({ pairingExpiresAt: now - 1 }), now)).toBeNull()
    expect(pairingQrValue(status({ pairingExpiresAt: now + 1 }), now)).not.toBeNull()
  })
})
