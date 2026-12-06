import { createPrivateKey } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { electronMock } = await import('./helpers/electron-mock')
  const mock = electronMock({ prefix: 'ea-access-key-' })
  return {
    ...mock,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(Buffer.from(value, 'utf8').toString('base64'), 'utf8'),
      decryptString: (value: Buffer) => Buffer.from(value.toString('utf8'), 'base64').toString('utf8'),
    },
  }
})

import {
  createRemoteAccessKey,
  deleteRemoteAccessKey,
  loadRemoteAccessKey,
  REMOTE_ACCESS_KEY,
  toAccessKeyMaterial,
} from '../../src/main/services/remote-access/access-key'
import { keystoreService } from '../../src/main/services/keystore-service'

function hostKeyOf(privateKey: string): ReturnType<typeof createPrivateKey> {
  return createPrivateKey({ key: Buffer.from(privateKey, 'base64url'), format: 'der', type: 'pkcs8' })
}

describe('remote access key (keystore)', () => {
  it('生成:256 位的码 + 一对 P-256 主机密钥,整体作为一条 keystore 秘密保存', async () => {
    const key = await createRemoteAccessKey()
    expect(Buffer.from(key.code, 'base64url')).toHaveLength(32)
    expect(key.code).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(hostKeyOf(key.hostPrivateKey).asymmetricKeyType).toBe('ec')
    expect(key.createdAt).toBeGreaterThan(1_600_000_000)
    // 同一条秘密读回来是同一把
    expect(await loadRemoteAccessKey()).toEqual(key)
    expect(JSON.parse(keystoreService.getSecret(REMOTE_ACCESS_KEY) ?? 'null')).toEqual({
      code: key.code,
      hostPrivateKey: key.hostPrivateKey,
      createdAt: key.createdAt,
    })
    await deleteRemoteAccessKey()
  })

  it('重新生成 = 换一把:码与主机密钥都不同,旧的那把从 keystore 里消失', async () => {
    const first = await createRemoteAccessKey()
    const second = await createRemoteAccessKey()
    expect(second.code).not.toBe(first.code)
    expect(second.hostPrivateKey).not.toBe(first.hostPrivateKey)
    expect(await loadRemoteAccessKey()).toEqual(second)
    await deleteRemoteAccessKey()
    expect(await loadRemoteAccessKey()).toBeNull()
    expect(keystoreService.getSecret(REMOTE_ACCESS_KEY)).toBeUndefined()
  })

  it('keystore 里没有、或存的不是一把合法的钥匙:当作没有钥匙(宁可让老师重新生成,也不带病使用)', async () => {
    expect(await loadRemoteAccessKey()).toBeNull()
    keystoreService.setSecret(REMOTE_ACCESS_KEY, 'not-json')
    expect(await loadRemoteAccessKey()).toBeNull()
    keystoreService.setSecret(REMOTE_ACCESS_KEY, JSON.stringify({ code: 'short', hostPrivateKey: 'x' }))
    expect(await loadRemoteAccessKey()).toBeNull()
    const valid = await createRemoteAccessKey()
    keystoreService.setSecret(
      REMOTE_ACCESS_KEY,
      JSON.stringify({ ...valid, code: valid.code.slice(0, 20) }),
    )
    expect(await loadRemoteAccessKey()).toBeNull()
    await deleteRemoteAccessKey()
  })

  it('toAccessKeyMaterial 是交给 Agent 的形状(码 + 主机私钥 + 生成时间)', async () => {
    const key = await createRemoteAccessKey()
    expect(toAccessKeyMaterial(key)).toEqual({
      code: key.code,
      hostPrivateKey: key.hostPrivateKey,
      createdAt: Math.floor(key.createdAt / 1000),
    })
    await deleteRemoteAccessKey()
  })
})
