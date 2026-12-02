import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { electronMock } = await import('./helpers/electron-mock')
  const mock = electronMock({ prefix: 'ea-remote-key-' })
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
  deleteRemoteDeviceIdentity,
  getOrCreateRemoteDeviceIdentity,
  REMOTE_DEVICE_PRIVATE_KEY,
} from '../../src/main/services/remote-access/device-identity'
import { keystoreService } from '../../src/main/services/keystore-service'

describe('remote device identity', () => {
  it('P-256 私钥只以 safeStorage 密文落盘，重置时删除', async () => {
    const first = await getOrCreateRemoteDeviceIdentity()
    const second = await getOrCreateRemoteDeviceIdentity()
    expect(second.privateKey).toBe(first.privateKey)
    expect(second.deviceId).toBe(first.deviceId)
    expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]+$/)

    const disk = await readFile(path.join(app.getPath('userData'), 'keystore.enc'))
    expect(disk.includes(Buffer.from(first.privateKey, 'utf8'))).toBe(false)
    const decrypted = JSON.parse(safeStorage.decryptString(disk)) as Record<string, string>
    expect(decrypted).toEqual({ [`__secret__:${REMOTE_DEVICE_PRIVATE_KEY}`]: first.privateKey })

    await deleteRemoteDeviceIdentity()
    expect(keystoreService.getSecret(REMOTE_DEVICE_PRIVATE_KEY)).toBeUndefined()
  })

  it('固定 PKCS8 base64url fixture 导出相同 SPKI 与 deviceId', async () => {
    const privateKey =
      'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgtTfz_5eF2y5HWL_4cXa86M3cfsTvIguZcq3vO7g9iAehRANCAAT-V1-VhpRsCf3GnI-HRiz1-Hw4utOp1ZJCFxYkZaIcC1KcDqIwZEplLJEfJlRijIWoZU1bIAYrfYFTlx42g1wp'
    keystoreService.setSecret(REMOTE_DEVICE_PRIVATE_KEY, privateKey)
    await keystoreService.flush()
    const identity = await getOrCreateRemoteDeviceIdentity()
    expect(identity.privateKey).toBe(privateKey)
    expect(identity.publicKey).toBe(
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE_ldflYaUbAn9xpyPh0Ys9fh8OLrTqdWSQhcWJGWiHAtSnA6iMGRKZSyRHyZUYoyFqGVNWyAGK32BU5ceNoNcKQ',
    )
    expect(identity.deviceId).toBe('rYft_tx1Lt5DwTSHJW1qitTgPRBIGxp0V3qv8Exqvow')
    await deleteRemoteDeviceIdentity()
  })
})
