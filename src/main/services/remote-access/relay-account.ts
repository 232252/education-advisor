// =============================================================
// relay-account — 中继账号(电脑端登录)
//
// 中继可以开启账号登录:开启后设备注册(/device)必须带上账号换来的 token。
// 账号密码只存 keystore(safeStorage 加密),token 只留内存、不落盘。
// 手机端不受影响:配对页与实验申请页靠一次性二维码授权,不需要账号。
// =============================================================

import type { RemoteRelayAuth } from '@shared/remote-protocol'
import { safeStorage } from 'electron'
import { keystoreService } from '../keystore-service'

const ACCOUNT_USER_KEY = 'ea-remote-account-user-v1'
const ACCOUNT_PASSWORD_KEY = 'ea-remote-account-password-v1'

/** 与中继 newAccountAuth 的限制一致(用户名 ≤128 字节、口令 8–1024 字节)。 */
export const ACCOUNT_USER_MAX_BYTES = 128
export const ACCOUNT_PASSWORD_MIN_BYTES = 8
export const ACCOUNT_PASSWORD_MAX_BYTES = 1024

const HEALTH_TIMEOUT_MS = 5_000
const LOGIN_TIMEOUT_MS = 10_000

export type RelayAccountIssue =
  | 'invalid-input'
  | 'invalid-credentials'
  | 'locked'
  | 'login-disabled'
  | 'relay-unreachable'

export class RelayAccountError extends Error {
  constructor(
    readonly issue: RelayAccountIssue,
    message: string,
  ) {
    super(message)
    this.name = 'RelayAccountError'
  }
}

export interface RelayAccountCredentials {
  username: string
  password: string
}

export function validateRelayAccount(
  username: unknown,
  password: unknown,
): RelayAccountCredentials {
  const name = typeof username === 'string' ? username.trim() : ''
  const secret = typeof password === 'string' ? password : ''
  const hasControlCharacter = [...name].some((character) => {
    const code = character.charCodeAt(0)
    return code <= 31 || code === 127
  })
  if (!name || Buffer.byteLength(name, 'utf8') > ACCOUNT_USER_MAX_BYTES || hasControlCharacter) {
    throw new RelayAccountError(
      'invalid-input',
      'Account username must be 1-128 bytes without control characters',
    )
  }
  const bytes = Buffer.byteLength(secret, 'utf8')
  if (bytes < ACCOUNT_PASSWORD_MIN_BYTES || bytes > ACCOUNT_PASSWORD_MAX_BYTES) {
    throw new RelayAccountError(
      'invalid-input',
      `Account password must be ${ACCOUNT_PASSWORD_MIN_BYTES}-${ACCOUNT_PASSWORD_MAX_BYTES} bytes`,
    )
  }
  return { username: name, password: secret }
}

export async function loadRelayAccount(): Promise<RelayAccountCredentials | null> {
  if (!keystoreService.loaded) await keystoreService.ready()
  const username = keystoreService.getSecret(ACCOUNT_USER_KEY)
  const password = keystoreService.getSecret(ACCOUNT_PASSWORD_KEY)
  if (!username || !password) return null
  return { username, password }
}

/** 与设备私钥同一套保护:safeStorage 不可用时宁可不存,也不落明文。 */
export async function saveRelayAccount(credentials: RelayAccountCredentials): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('safeStorage is unavailable; relay account cannot be protected')
  }
  await keystoreService.ready()
  keystoreService.setSecret(ACCOUNT_USER_KEY, credentials.username)
  keystoreService.setSecret(ACCOUNT_PASSWORD_KEY, credentials.password)
  await keystoreService.flush()
}

export async function clearRelayAccount(): Promise<void> {
  await keystoreService.ready()
  keystoreService.deleteSecret(ACCOUNT_USER_KEY)
  keystoreService.deleteSecret(ACCOUNT_PASSWORD_KEY)
  await keystoreService.flush()
}

function timedSignal(timeoutMs: number): {
  signal: AbortSignal
  done: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  return { signal: controller.signal, done: () => clearTimeout(timer) }
}

export interface RelayHealth {
  auth: RemoteRelayAuth
  /** 中继是否支持访问钥匙:/health 明确回答才下结论,探测不到是 null */
  accessKey: boolean | null
}

/**
 * 探测中继的 /health:{"status":"ok","auth":"required"|"off","accessKey":true}。
 * 探测不到就不猜,auth 返回 unknown(由 Agent 的 401 兜底),accessKey 返回 null。
 */
export async function probeRelayHealth(relayUrl: string): Promise<RelayHealth> {
  const guard = timedSignal(HEALTH_TIMEOUT_MS)
  try {
    const response = await fetch(`${relayUrl}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: guard.signal,
      // 中继地址来自设置:不跟随重定向,凭据与探测都不被带到别的主机。
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    if (!response.ok) return { auth: 'unknown', accessKey: null }
    const health = (await response.json()) as { auth?: unknown; accessKey?: unknown }
    if (health.auth !== 'required' && health.auth !== 'off') {
      return { auth: 'unknown', accessKey: null }
    }
    // 旧中继的 /health 没有能力位:答得出 auth 却不说 accessKey,就是不支持。
    return { auth: health.auth, accessKey: health.accessKey === true }
  } catch {
    return { auth: 'unknown', accessKey: null }
  } finally {
    guard.done()
  }
}

/** 探测中继是否要求账号登录(只要 auth 那一项)。 */
export async function probeRelayAuth(relayUrl: string): Promise<RemoteRelayAuth> {
  return (await probeRelayHealth(relayUrl)).auth
}

export interface RelayLoginSession {
  token: string
  /** Unix 秒;中继没给时为 0 */
  expiresAt: number
}

/**
 * 用账号密码向中继换 token(POST /auth/login)。请求体与响应都不进日志:
 * 响应体只取 token,错误一律归结成问题码。
 */
export async function loginToRelay(
  relayUrl: string,
  credentials: RelayAccountCredentials,
): Promise<RelayLoginSession> {
  const guard = timedSignal(LOGIN_TIMEOUT_MS)
  let status = 0
  let data: Record<string, unknown> | null = null
  try {
    const response = await fetch(`${relayUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username: credentials.username, password: credentials.password }),
      signal: guard.signal,
      // 307/308 会把带口令的请求体原样重放到别的主机,这里一律当失败。
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    status = response.status
    try {
      data = (await response.json()) as Record<string, unknown>
    } catch {
      // 非 JSON 响应(网关错误页等)按状态码处理
    }
  } catch {
    throw new RelayAccountError('relay-unreachable', 'Relay login endpoint is unreachable')
  } finally {
    guard.done()
  }
  if (status === 429) throw new RelayAccountError('locked', 'Too many login attempts')
  if (status === 401) {
    throw new RelayAccountError('invalid-credentials', 'Relay rejected the account credentials')
  }
  if (status === 404) {
    throw new RelayAccountError('login-disabled', 'Account login is not enabled on this relay')
  }
  const token = data?.token
  if (
    status !== 200 ||
    typeof token !== 'string' ||
    token.length < 32 ||
    !/^[A-Za-z0-9_-]+$/.test(token)
  ) {
    throw new RelayAccountError('relay-unreachable', 'Unexpected relay login response')
  }
  return { token, expiresAt: typeof data?.expiresAt === 'number' ? data.expiresAt : 0 }
}
