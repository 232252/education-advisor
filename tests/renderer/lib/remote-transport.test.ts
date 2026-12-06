import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  RemoteBrowserSession,
  RemoteSecureDirection,
  RemoteSecureFrame,
} from '@shared/remote-protocol'
import {
  RemoteSecureChannel,
  classifyRemoteClose,
  getRemotePageContext,
  isControlledDownloadPath,
  readRemoteBrowserSession,
  remoteBasePath,
} from '../../../src/renderer/lib/remote-transport'

async function makeSession(): Promise<RemoteBrowserSession> {
  const viewer = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  const host = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  return {
    viewerPrivateKey: await webcrypto.subtle.exportKey('jwk', viewer.privateKey),
    claim: {
      deviceId: 'device-1',
      epoch: 7,
      devicePublicKey: 'unused',
      hostEphemeralPublicKey: Buffer.from(await webcrypto.subtle.exportKey('spki', host.publicKey)).toString('base64url'),
      hostSignature: 'unused',
      pairingCode: 'test-code',
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      iceServers: [],
      allowRelay: true,
    },
  }
}

describe('remote base path', () => {
  beforeEach(() => window.history.replaceState(null, '', '/app/device-1/#/settings'))
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('本地与远程 HTTP 入口兼容,HashRouter 不影响识别', () => {
    expect(remoteBasePath('/upload')).toBe('/app/device-1/upload')
    expect(remoteBasePath('/im/')).toBe('/app/device-1/im/')
    expect(remoteBasePath('/app/device-1/ws')).toBe('/app/device-1/ws')
    expect(getRemotePageContext()).toEqual({ deviceId: 'device-1', basePath: '/app/device-1' })
  })

  it('仅放行同源受控下载端点', () => {
    expect(isControlledDownloadPath('/download')).toBe(true)
    expect(isControlledDownloadPath('/app/device-1/download')).toBe(true)
    expect(isControlledDownloadPath('/app/device-1/downloads/abc_1')).toBe(true)
    expect(isControlledDownloadPath('/app/device-1/downloads/abc/evil')).toBe(false)
    expect(isControlledDownloadPath('/app/device-1/im/')).toBe(false)
  })

  it('本地模式路径保持不变', () => {
    window.history.replaceState(null, '', '/#/settings')
    expect(getRemotePageContext()).toBeNull()
    expect(remoteBasePath('/upload')).toBe('/upload')
    expect(isControlledDownloadPath('/download?x=1')).toBe(false)
    expect(isControlledDownloadPath('/download')).toBe(true)
  })
})

describe('remote secure frame', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto)
    window.history.replaceState(null, '', '/app/device-1/')
  })
  afterEach(() => vi.unstubAllGlobals())

  it('ECDH + HKDF-SHA256 + AES-GCM 双向加解密,序号按方向单调递增', async () => {
    const session = await makeSession()
    const viewer = await RemoteSecureChannel.create(session)
    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    const first = JSON.parse(await viewer.encode({ kind: 'rpc', payload: '{"id":"1"}' }))
    const second = JSON.parse(await viewer.encode({ kind: 'rpc', payload: '{"id":"2"}' }))
    expect(first).toMatchObject({ v: 1, epoch: 7, seq: 1, dir: 'c2d' })
    expect(second.seq).toBe(2)
    expect(Buffer.from(first.iv, 'base64url')).toHaveLength(12)
    await expect(host.decode(JSON.stringify(first))).resolves.toEqual({ kind: 'rpc', payload: '{"id":"1"}' })
    const response = await host.encode({ kind: 'rpc', payload: 'ok' })
    await expect(viewer.decode(response)).resolves.toEqual({ kind: 'rpc', payload: 'ok' })
  })

  it('拒绝重放、旧 epoch、错误方向与篡改密文', async () => {
    const session = await makeSession()
    const viewer = await RemoteSecureChannel.create(session)
    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    const raw = await viewer.encode({ kind: 'rpc', payload: 'once' })
    await host.decode(raw)
    await expect(host.decode(raw)).rejects.toThrow('secure frame rejected')
    const frame = JSON.parse(raw)
    await expect(host.decode(JSON.stringify({ ...frame, epoch: 6 }))).rejects.toThrow('secure frame rejected')
    await expect(host.decode(JSON.stringify({ ...frame, seq: 1, dir: 'd2c' }))).rejects.toThrow('secure frame rejected')
    frame.data = Buffer.from('tampered').toString('base64url')
    frame.seq = 2
    await expect(host.decode(JSON.stringify(frame))).rejects.toThrow('invalid secure frame length')
  })

  it('AES-GCM AAD 绑定 epoch/seq/dir,改序号不能重放密文', async () => {
    const session = await makeSession()
    const viewer = await RemoteSecureChannel.create(session)
    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    const frame = JSON.parse(await viewer.encode({ kind: 'rpc', payload: 'bound' }))
    frame.seq = 2
    await expect(host.decode(JSON.stringify(frame))).rejects.toThrow('authentication failed')
  })

  it('并发重复帧也只接受一次', async () => {
    const session = await makeSession()
    const viewer = await RemoteSecureChannel.create(session)
    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    const raw = await viewer.encode({ kind: 'rpc', payload: 'once' })
    const results = await Promise.allSettled([host.decode(raw), host.decode(raw)])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
  })

  it('同一条会话里重建通道:上行序号可以从断开的地方接着数,对端照常接受', async () => {
    const session = await makeSession()
    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    const first = await RemoteSecureChannel.create(session)
    await first.encode({ kind: 'rpc', payload: '{"id":"1"}' })
    const before = JSON.parse(await first.encode({ kind: 'rpc', payload: '{"id":"2"}' }))
    expect(before.seq).toBe(2)
    // 断线重连 = 同一会话新建一条通道;对端按 epoch 严格递增地防重放,从 1 重来会被丢掉。
    const resumed = await RemoteSecureChannel.create(session)
    resumed.resumeSendSequence(2)
    resumed.resumeSendSequence(1)
    resumed.resumeSendSequence(Number.NaN)
    const after = JSON.parse(await resumed.encode({ kind: 'rpc', payload: '{"id":"3"}' }))
    expect(after.seq).toBe(3)
    await expect(host.decode(JSON.stringify(after))).resolves.toEqual({ kind: 'rpc', payload: '{"id":"3"}' })
    // 下行方向不参与续号:它解的是对端的序号。
    const fresh = await RemoteSecureChannel.create(session)
    expect(JSON.parse(await fresh.encode({ kind: 'rpc', payload: 'x' })).seq).toBe(1)
  })

  it('校验 claim 的 deviceId、epoch、过期时间与 terminal 标记', async () => {
    const session = await makeSession()
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).toEqual(session)
    session.claim.expiresAt = Math.floor(Date.now() / 1000) - 1
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).toBeNull()
    session.claim.expiresAt = Math.floor(Date.now() / 1000) + 60
    session.claim.epoch = 0
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).toBeNull()
  })

  /** 与 Agent(Go)共用的会话密钥派生夹具:同一组输入,两边必须算出同一把钥匙。 */
  const kdf = JSON.parse(
    readFileSync(join(import.meta.dirname, 'fixtures/remote-key-kdf.json'), 'utf8'),
  ) as {
    deviceId: string
    epoch: number
    viewerPrivateKey: JsonWebKey
    hostEphemeralPublicKey: string
    oneTimeCode: string
    oneTimeKey: string
    viaKeyKey: string
  }

  async function openWithFixtureKey(
    frame: RemoteSecureFrame,
    dir: RemoteSecureDirection,
    keyBase64Url: string,
  ): Promise<string> {
    const aad = Buffer.alloc(20 + dir.length)
    aad.writeUInt32LE(frame.v, 0)
    aad.writeBigUInt64BE(BigInt(frame.epoch), 4)
    aad.writeBigUInt64BE(BigInt(frame.seq), 12)
    aad.write(dir, 20, 'latin1')
    const key = await webcrypto.subtle.importKey(
      'raw',
      Buffer.from(keyBase64Url, 'base64url'),
      'AES-GCM',
      false,
      ['decrypt'],
    )
    const plain = await webcrypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: Buffer.from(frame.iv, 'base64url'),
        additionalData: aad,
        tagLength: 128,
      },
      key,
      Buffer.from(frame.data, 'base64url'),
    )
    return Buffer.from(plain).toString('utf8')
  }

  it('会话密钥与 Agent(Go)一致:一次性二维码用配对码、访问钥匙用主机公钥做派生材料', async () => {
    for (const viaKey of [false, true]) {
      const channel = await RemoteSecureChannel.create(
        {
          viewerPrivateKey: kdf.viewerPrivateKey,
          claim: {
            deviceId: kdf.deviceId,
            epoch: kdf.epoch,
            devicePublicKey: 'unused',
            hostEphemeralPublicKey: kdf.hostEphemeralPublicKey,
            hostSignature: 'unused',
            // 钥匙的码不回给手机
            pairingCode: viaKey ? '' : kdf.oneTimeCode,
            viaKey,
            expiresAt: Math.floor(Date.now() / 1000) + 60,
            iceServers: [],
            allowRelay: true,
          },
        },
        webcrypto.subtle,
        'c2d',
      )
      const frame = JSON.parse(
        await channel.encode({ kind: 'rpc', payload: 'hello' }),
      ) as RemoteSecureFrame
      const want = viaKey ? kdf.viaKeyKey : kdf.oneTimeKey
      await expect(openWithFixtureKey(frame, 'c2d', want)).resolves.toBe('{"kind":"rpc","payload":"hello"}')
      // 两种会话的密钥互不相通:拿另一种的钥匙解不开。
      const other = viaKey ? kdf.oneTimeKey : kdf.viaKeyKey
      await expect(openWithFixtureKey(frame, 'c2d', other)).rejects.toThrow()
    }
  })

  it('中继的关闭码翻成原因;断网、正常关闭、旧中继的 1008 不是明确原因', () => {
    expect(classifyRemoteClose(4001)).toBe('replaced')
    expect(classifyRemoteClose(4002)).toBe('owner')
    expect(classifyRemoteClose(4003)).toBe('key-revoked')
    expect(classifyRemoteClose(4004)).toBe('device-offline')
    expect(classifyRemoteClose(4005)).toBe('session-ended')
    for (const code of [1000, 1006, 1008, 1011, 4000, 4006, 0]) {
      expect(classifyRemoteClose(code)).toBeNull()
    }
  })
})
