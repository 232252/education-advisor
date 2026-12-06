// =============================================================
// access-key — 访问钥匙(长期有效、可作废)
//
// 钥匙 = 256 位的随机码 + 一对 P-256 主机密钥。扫过它的手机以后可以随时重新连接,
// 直到这把钥匙被作废或重新生成。材料只存在 keystore(safeStorage 加密)里,
// 启动时经 stdin 配置交给 Agent;码与主机私钥都不进日志。
// =============================================================

import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import type { RemoteAccessKeyMaterial } from '@shared/remote-protocol'
import { safeStorage } from 'electron'
import { keystoreService } from '../keystore-service'

export const REMOTE_ACCESS_KEY = 'ea-remote-access-key-v1'

/** 与中继 protocol.AccessKeyBytes 一致。 */
const CODE_BYTES = 32

export interface RemoteAccessKey {
  /** 256 位随机码(base64url) */
  code: string
  /** 主机私钥(PKCS#8,base64url) */
  hostPrivateKey: string
  /** 生成时间(Unix 毫秒) */
  createdAt: number
}

function parseKey(value: unknown): RemoteAccessKey | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    typeof record.code !== 'string' ||
    typeof record.hostPrivateKey !== 'string' ||
    typeof record.createdAt !== 'number' ||
    !Number.isFinite(record.createdAt)
  ) {
    return null
  }
  const code = Buffer.from(record.code, 'base64url')
  if (code.length !== CODE_BYTES || code.toString('base64url') !== record.code) return null
  try {
    const key = createPrivateKey({
      key: Buffer.from(record.hostPrivateKey, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    })
    if (key.asymmetricKeyType !== 'ec') return null
  } catch {
    return null
  }
  return {
    code: record.code,
    hostPrivateKey: record.hostPrivateKey,
    createdAt: record.createdAt,
  }
}

/** 读出保存的钥匙;没有、或存的不是一把合法的钥匙,都返回 null。 */
export async function loadRemoteAccessKey(): Promise<RemoteAccessKey | null> {
  await keystoreService.ready()
  const stored = keystoreService.getSecret(REMOTE_ACCESS_KEY)
  if (!stored) return null
  try {
    return parseKey(JSON.parse(stored))
  } catch {
    return null
  }
}

/** 生成一把新钥匙并保存(已有的一把随之被替换:旧钥匙立即失效)。 */
export async function createRemoteAccessKey(): Promise<RemoteAccessKey> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('safeStorage is unavailable; the remote access key cannot be protected')
  }
  await keystoreService.ready()
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const key: RemoteAccessKey = {
    code: randomBytes(CODE_BYTES).toString('base64url'),
    hostPrivateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
    createdAt: Date.now(),
  }
  keystoreService.setSecret(REMOTE_ACCESS_KEY, JSON.stringify(key))
  await keystoreService.flush()
  return key
}

/** 作废:从 keystore 删掉。中继上的那一半由 Agent 的 key.revoke 同步。 */
export async function deleteRemoteAccessKey(): Promise<void> {
  await keystoreService.ready()
  keystoreService.deleteSecret(REMOTE_ACCESS_KEY)
  await keystoreService.flush()
}

/** 交给 Agent 的形状(Agent 的 createdAt 是 Unix 秒)。 */
export function toAccessKeyMaterial(key: RemoteAccessKey): RemoteAccessKeyMaterial {
  return {
    code: key.code,
    hostPrivateKey: key.hostPrivateKey,
    createdAt: Math.floor(key.createdAt / 1000),
  }
}
