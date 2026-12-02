import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { safeStorage } from 'electron'
import { keystoreService } from '../keystore-service'

export const REMOTE_DEVICE_PRIVATE_KEY = 'ea-remote-device-private-key-v1'

export interface RemoteDeviceIdentity {
  deviceId: string
  publicKey: string
  privateKey: string
}

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64url')
}

function identityFromPrivateKey(privateKey: string): RemoteDeviceIdentity | null {
  try {
    const der = Buffer.from(privateKey, 'base64url')
    if (der.length === 0) return null
    const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    if (key.asymmetricKeyType !== 'ec') return null
    const spki = createPublicKey(key).export({ format: 'der', type: 'spki' })
    const deviceDigest = createHash('sha256')
      .update('ea-remote-device-v1\0')
      .update(spki)
      .digest()
      .subarray(0, 32)
    return {
      deviceId: base64Url(deviceDigest),
      publicKey: base64Url(spki),
      privateKey,
    }
  } catch {
    return null
  }
}

/**
 * The base64url PKCS8 private key only exists as a keystore secret. keystore-service encrypts
 * the complete JSON value with Electron safeStorage before its atomic disk write.
 */
export async function getOrCreateRemoteDeviceIdentity(): Promise<RemoteDeviceIdentity> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('safeStorage is unavailable; remote device identity cannot be protected')
  }
  await keystoreService.ready()
  const stored = keystoreService.getSecret(REMOTE_DEVICE_PRIVATE_KEY)
  const restored = stored ? identityFromPrivateKey(stored) : null
  if (restored) return restored

  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
  const identity = identityFromPrivateKey(privateKey)
  if (!identity) throw new Error('Failed to derive remote device identity')
  keystoreService.setSecret(REMOTE_DEVICE_PRIVATE_KEY, privateKey)
  await keystoreService.flush()
  return identity
}

export async function deleteRemoteDeviceIdentity(): Promise<void> {
  await keystoreService.ready()
  keystoreService.deleteSecret(REMOTE_DEVICE_PRIVATE_KEY)
  await keystoreService.flush()
}
