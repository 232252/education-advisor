import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type {
  RemoteAccessKeyPayload,
  RemoteAccessStatus,
  RemoteAgentCommand,
  RemoteAgentConfig,
  RemoteAgentEvent,
  RemoteApplyPayload,
  RemoteAuthIssue,
  RemoteConnectionMode,
  RemotePairingPayload,
  RemoteRelayAuth,
} from '@shared/remote-protocol'
import { REMOTE_DEFAULT_RELAY } from '@shared/remote-protocol'
import { app } from 'electron'
import { errText } from '../../utils/err-text'
import { log } from '../../utils/logger'
import { labApplicationsService } from '../lab/applications-service'
import { resolveAppDataDir } from '../paths'
import { settingsService } from '../settings-service'
import { type GatewayHandle, startWebUiGateway } from '../webui/gateway'
import { remoteWebSecurityHeaders } from '../webui/security'
import {
  createRemoteAccessKey,
  deleteRemoteAccessKey,
  loadRemoteAccessKey,
  type RemoteAccessKey,
  toAccessKeyMaterial,
} from './access-key'
import {
  deleteRemoteDeviceIdentity,
  getOrCreateRemoteDeviceIdentity,
  type RemoteDeviceIdentity,
} from './device-identity'
import {
  clearRelayAccount,
  loadRelayAccount,
  loginToRelay,
  probeRelayAuth,
  probeRelayHealth,
  type RelayAccountCredentials,
  RelayAccountError,
  type RelayAccountIssue,
  saveRelayAccount,
  validateRelayAccount,
} from './relay-account'
import {
  allowsInsecureRemoteRelay,
  type NormalizedRemoteRelay,
  normalizeRemoteRelayUrl,
} from './relay-url'

const STARTUP_TIMEOUT_MS = 10_000
const AGENT_STOP_GRACE_MS = 600
const STDERR_LIMIT_BYTES = 4096
const STDOUT_LINE_LIMIT_BYTES = 64 * 1024

/** 中继登录环节的提示:渲染层按 authIssue 出本地化文案,这里是日志与兜底。 */
const LOGIN_MESSAGES = {
  'login-required': '中继已开启账号登录：请先在「设置 → 远程访问 → 中继账号」里登录。',
  'invalid-credentials': '中继账号或密码不正确，请重新登录。',
  'login-locked': '中继账号登录尝试次数过多，请稍后再试。',
  'relay-unreachable': '连不上中继的登录接口，请检查网络后重试。',
} satisfies Record<Exclude<RemoteAuthIssue, null>, string>

const LOGIN_ISSUES = {
  'invalid-input': 'invalid-credentials',
  'invalid-credentials': 'invalid-credentials',
  locked: 'login-locked',
  'relay-unreachable': 'relay-unreachable',
} satisfies Record<Exclude<RelayAccountIssue, 'login-disabled'>, Exclude<RemoteAuthIssue, null>>

type RemoteState = RemoteAccessStatus['state']

function officialRelay(): NormalizedRemoteRelay {
  return { url: REMOTE_DEFAULT_RELAY, origin: new URL(REMOTE_DEFAULT_RELAY).origin }
}

interface ActiveAgent {
  process: ChildProcessWithoutNullStreams
  intentionalExit: boolean
  failureReported: boolean
  /** 这个 Agent 进程已经报过一次 401(auth 事件);它会按退避反复重试同一个 token */
  authReported: boolean
  stderrTail: string
  stderrTruncated: boolean
}

/** 等 Agent 回一条带请求号的事件(配对码 / 实验申请链接)。 */
interface PendingReply<T> {
  requestId: string
  resolve: (payload: T) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

type PendingPairing = PendingReply<RemotePairingPayload>
type PendingApply = PendingReply<RemoteApplyPayload>
type PendingKey = PendingReply<RemoteAccessKeyPayload>

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isPairingPayload(value: unknown): value is RemotePairingPayload {
  if (!isRecord(value)) return false
  return (
    value.v === 1 &&
    typeof value.relay === 'string' &&
    typeof value.deviceId === 'string' &&
    typeof value.pub === 'string' &&
    typeof value.eph === 'string' &&
    typeof value.sig === 'string' &&
    typeof value.code === 'string' &&
    typeof value.exp === 'number'
  )
}

function isApplyPayload(value: unknown): value is RemoteApplyPayload {
  return (
    isRecord(value) &&
    value.v === 1 &&
    typeof value.relay === 'string' &&
    typeof value.deviceId === 'string' &&
    typeof value.code === 'string' &&
    typeof value.exp === 'number'
  )
}

function isConnectionMode(value: unknown): value is RemoteConnectionMode {
  return value === 'p2p' || value === 'turn' || value === 'relay' || value === 'offline'
}

/** 访问钥匙载荷没有 exp(长期有效),所以不沿用一次性二维码的校验。 */
function isAccessKeyPayload(value: unknown): value is RemoteAccessKeyPayload {
  return (
    isRecord(value) &&
    value.v === 1 &&
    value.kind === 'key' &&
    typeof value.relay === 'string' &&
    typeof value.deviceId === 'string' &&
    typeof value.pub === 'string' &&
    typeof value.eph === 'string' &&
    typeof value.sig === 'string' &&
    typeof value.code === 'string'
  )
}

/** Agent 的 createdAt / lastUsedAt 是 Unix 秒;兼容毫秒。 */
function unixMillis(value: number): number {
  return value < 1_000_000_000_000 ? value * 1000 : value
}

function pairingExpiryMillis(value: number): number {
  return value < 1_000_000_000_000 ? value * 1000 : value
}

function redactSecrets(value: string, secrets: Iterable<string>): string {
  let redacted = value
  for (const secret of secrets) {
    if (!secret) continue
    redacted = redacted.split(secret).join('[redacted]')
  }
  return redacted
    .replace(
      /(["']?(?:bridgeToken|devicePrivateKey|privateKey|pairingCode|code|token|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1[redacted]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/[A-Za-z0-9+/_-]{100,}={0,2}/g, '[redacted]')
}

export class RemoteAccessService {
  private agent: ActiveAgent | null = null
  private gateway: GatewayHandle | null = null
  private identity: RemoteDeviceIdentity | null = null
  private bridgeToken = ''
  private state: RemoteState = 'disabled'
  private error: string | null = null
  private pairing: RemotePairingPayload | null = null
  private pairingExpiresAt: number | null = null
  private controllerEpoch: number | null = null
  private connectionMode: RemoteConnectionMode = 'offline'
  private pendingPairing: PendingPairing | null = null
  private pendingApply: PendingApply | null = null
  private pendingKey: PendingKey | null = null
  /** 访问钥匙:材料在 keystore 里(这里留一份只读副本),载荷(二维码内容)由 Agent 签好经 key 事件带回。 */
  private accessKey: RemoteAccessKey | null = null
  private accessKeyPayload: RemoteAccessKeyPayload | null = null
  private accessKeyCreatedAt: number | null = null
  private accessKeyLastUsedAt: number | null = null
  private relaySupportsKey: boolean | null = null
  private controllerViaKey = false
  private operation: Promise<void> = Promise.resolve()
  private lastStartKey: string | null = null
  private relayAuth: RemoteRelayAuth = 'unknown'
  private account: string | null = null
  private authIssue: RemoteAuthIssue = null
  /** 中继登录换到的 token:只留内存,Agent 注册设备时带上;accountTokenRelay 记它属于哪个中继。 */
  private accountToken = ''
  private accountTokenRelay = ''
  /** 本轮启动里已经为 401 自动重登过一次;再被拒就停下来报错,不无限重启。 */
  private authRetrySpent = false

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.operation.then(work, work)
    this.operation = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * 「自部署中继」关着一律走官方中继(设置里残留的自填地址不生效);
   * 打开后才采用自填地址,非法时返回 null,由调用方报错——不偷偷回落到官方中继。
   */
  private relayInput(): NormalizedRemoteRelay | null {
    const general = settingsService.getSettings().general
    if (general.remoteRelaySelfHosted !== true) return officialRelay()
    return normalizeRemoteRelayUrl(general.remoteRelayUrl, {
      allowInsecureHttp: allowsInsecureRemoteRelay(process.env, app.isPackaged),
    })
  }

  private configKey(): string {
    const general = settingsService.getSettings().general
    return [
      general.remoteAccessEnabled === true ? '1' : '0',
      this.relayInput()?.url ?? '',
      general.remoteAccessAllowRelay === false ? '0' : '1',
    ].join('|')
  }

  getStatus(): RemoteAccessStatus {
    const general = settingsService.getSettings().general
    const now = Date.now()
    const pairingExpired =
      this.pairingExpiresAt !== null && this.pairingExpiresAt <= now && this.state === 'pairing'
    return {
      enabled: general.remoteAccessEnabled === true,
      state: pairingExpired ? 'online' : this.state,
      relayUrl: this.relayInput()?.url ?? '',
      deviceId: this.identity?.deviceId ?? null,
      pairing: pairingExpired ? null : this.pairing,
      pairingExpiresAt: pairingExpired ? null : this.pairingExpiresAt,
      controllerEpoch: this.controllerEpoch,
      connectionMode: this.connectionMode,
      error: this.error,
      relayAuth: this.relayAuth,
      account: this.account,
      authIssue: this.authIssue,
      accessKey: {
        present: this.accessKey !== null,
        relaySupported: this.relaySupportsKey,
        createdAt: this.accessKeyCreatedAt ?? this.accessKey?.createdAt ?? null,
        lastUsedAt: this.accessKeyLastUsedAt,
      },
      controllerViaKey: this.controllerViaKey,
    }
  }

  async init(): Promise<void> {
    await this.enqueue(async () => {
      this.account = (await loadRelayAccount())?.username ?? null
      this.accessKey = await loadRemoteAccessKey()
      await this.syncFromSettingsInner()
    })
  }

  async start(): Promise<void> {
    await this.enqueue(async () => {
      settingsService.update('general.remoteAccessEnabled', true)
      this.authRetrySpent = false
      // An explicit start is the user's retry action after an Agent crash. 已在跑时不动它:
      // 清掉 lastStartKey 会让下面的 sync 再起一个 Agent,两个 Agent 抢同一条控制连接。
      if (!this.agent || !this.gateway) this.lastStartKey = null
      await this.syncFromSettingsInner()
    })
  }

  async stop(): Promise<void> {
    await this.enqueue(async () => {
      settingsService.update('general.remoteAccessEnabled', false)
      await this.stopInner()
      this.lastStartKey = null
    })
  }

  /** Quit/reset cleanup must not rewrite the user's enabled preference. */
  async shutdown(): Promise<void> {
    await this.enqueue(() => this.stopInner())
  }

  async reset(): Promise<void> {
    await this.enqueue(async () => {
      await this.stopInner()
      await deleteRemoteDeviceIdentity()
      // 「重置」是整体清空:中继账号与手里的 token 一起丢,不留给下一位使用者;访问钥匙同理。
      await clearRelayAccount()
      await deleteRemoteAccessKey()
      this.forgetAccessKey()
      this.forgetAccountToken()
      this.account = null
      this.authIssue = null
      this.relayAuth = 'unknown'
      this.identity = null
      this.lastStartKey = null
      this.error = null
    })
  }

  async syncFromSettings(): Promise<void> {
    await this.enqueue(async () => {
      this.authRetrySpent = false
      await this.syncFromSettingsInner()
    })
  }

  /**
   * 登录中继账号:先向中继验证(密码错了不保存),再存进 keystore;远程访问开着就重启 Agent,
   * 让它带上新 token 注册。手机端不登录,配对页照旧靠一次性二维码。
   */
  async login(username: unknown, password: unknown): Promise<void> {
    const credentials = validateRelayAccount(username, password)
    await this.enqueue(async () => {
      this.authRetrySpent = false
      const relay = this.relayInput()
      if (!relay) throw new Error('remoteRelayUrl must be an absolute HTTPS URL')
      const auth = await probeRelayAuth(relay.url)
      if (auth === 'off') {
        // 中继没开登录:无从验证,也不需要 token;账号留着,等中继开启登录时直接可用。
        this.forgetAccountToken()
        this.relayAuth = 'off'
        this.authIssue = null
      } else if (auth === 'required') {
        this.relayAuth = 'required'
        await this.acquireToken(relay.url, credentials)
      }
      await saveRelayAccount(credentials)
      this.account = credentials.username
      this.authIssue = null
      await this.restartIfEnabled()
    })
  }

  /** 退出登录:删掉保存的账号与手里的 token;中继要求登录时远程访问会停在「需要登录」。 */
  async logout(): Promise<void> {
    await this.enqueue(async () => {
      this.authRetrySpent = false
      await clearRelayAccount()
      this.forgetAccountToken()
      this.account = null
      this.authIssue = null
      await this.restartIfEnabled()
    })
  }

  /**
   * 让中继签发一个实验申请一次性链接(10 分钟内、成功提交一次即作废)。
   * 载荷由中继签发后才回来;申请码不经过设置,也不落盘。
   */
  async createApply(): Promise<RemoteApplyPayload> {
    let pending!: Promise<RemoteApplyPayload>
    await this.enqueue(async () => {
      const active = this.requireAgent()
      if (this.pendingApply) throw new Error('An apply link request is already in flight')
      const requestId = randomUUID()
      pending = new Promise<RemoteApplyPayload>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.pendingApply?.requestId !== requestId) return
          this.pendingApply = null
          reject(new Error('Timed out waiting for the remote apply link payload'))
        }, STARTUP_TIMEOUT_MS)
        timer.unref?.()
        this.pendingApply = { requestId, resolve, reject, timer }
        try {
          this.sendCommand(active, { type: 'apply.create', requestId })
        } catch (error) {
          if (this.pendingApply?.requestId === requestId) this.pendingApply = null
          clearTimeout(timer)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    })
    // 与 pair() 同理:stop 可能紧接着就拒绝,先挂一个空的 catch 免得未处理拒绝。
    void pending.catch(() => {})
    return pending
  }

  private async syncFromSettingsInner(): Promise<void> {
    const general = settingsService.getSettings().general
    if (general.remoteAccessEnabled !== true) {
      await this.stopInner()
      this.lastStartKey = null
      return
    }

    const relay = this.relayInput()
    if (!relay) {
      await this.stopInner()
      this.state = 'error'
      this.error = 'remoteRelayUrl must be an absolute HTTPS URL'
      this.lastStartKey = null
      return
    }

    const key = this.configKey()
    if (this.agent && this.gateway && this.lastStartKey === key) return
    // 走到这里说明要(重新)起 Agent:先把可能还在跑的那套停干净,绝不叠第二个。
    if (this.agent || this.gateway) await this.stopInner()
    // A same-config sync after a crash must not resurrect a revoked session.
    if (!this.agent && !this.gateway && this.state === 'error' && this.lastStartKey === key) {
      return
    }
    try {
      await this.startInner(relay, general.remoteAccessAllowRelay !== false)
      this.lastStartKey = key
    } catch (error) {
      await this.stopInner()
      this.state = 'error'
      this.error = this.safeMessage(error)
      this.lastStartKey = key
      log('warn', 'remote-access', `start failed: ${this.error}`)
    }
  }

  async pair(): Promise<RemotePairingPayload> {
    let pending!: Promise<RemotePairingPayload>
    await this.enqueue(async () => {
      const active = this.requireAgent()
      const existing = this.getStatus().pairing
      if (existing) {
        pending = Promise.resolve(existing)
        return
      }
      if (this.pendingPairing) throw new Error('A pairing request is already in flight')
      const requestId = randomUUID()
      pending = new Promise<RemotePairingPayload>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.pendingPairing?.requestId !== requestId) return
          this.pendingPairing = null
          this.state = this.controllerEpoch === null ? 'online' : 'controlled'
          reject(new Error('Timed out waiting for the remote pairing payload'))
        }, STARTUP_TIMEOUT_MS)
        timer.unref?.()
        this.pendingPairing = { requestId, resolve, reject, timer }
        this.state = 'pairing'
        this.error = null
        try {
          this.sendCommand(active, { type: 'pair.create', requestId })
        } catch (error) {
          if (this.pendingPairing?.requestId === requestId) this.pendingPairing = null
          clearTimeout(timer)
          this.state = this.controllerEpoch === null ? 'online' : 'controlled'
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    })
    // A stop/revoke may reject immediately after setup; keep the rejection observed
    // until the caller receives the returned promise.
    void pending.catch(() => {})
    return pending
  }

  async revoke(): Promise<void> {
    await this.enqueue(async () => {
      this.rejectPendingPairing(new Error('Pairing request revoked'))
      const active = this.agent
      const wasRunning = Boolean(active && this.gateway)
      if (active && this.gateway) this.sendCommand(active, { type: 'revoke' })
      this.pairing = null
      this.pairingExpiresAt = null
      this.controllerEpoch = null
      this.controllerViaKey = false
      this.connectionMode = 'offline'
      if (wasRunning) this.state = 'online'
      this.error = null
    })
  }

  /**
   * 生成访问钥匙(已有则不换;要换先作废)。在跑的话把材料交给 Agent(key.set),等它回签好的
   * 载荷——界面拿它出二维码。没在跑时只存进 keystore,下次启动 Agent 随配置带过去。
   */
  async keyCreate(): Promise<RemoteAccessStatus> {
    await this.enqueue(async () => {
      if (this.accessKey) return
      this.accessKey = await createRemoteAccessKey()
      this.accessKeyCreatedAt = this.accessKey.createdAt
      this.accessKeyLastUsedAt = null
      const active = this.agent
      if (!active || !this.gateway) return
      let resolve!: (payload: RemoteAccessKeyPayload) => void
      let reject!: (error: Error) => void
      const waited = new Promise<RemoteAccessKeyPayload>((res, rej) => {
        resolve = res
        reject = rej
      })
      void waited.catch(() => {})
      const requestId = randomUUID()
      const timer = setTimeout(() => {
        if (this.pendingKey?.requestId !== requestId) return
        this.pendingKey = null
        reject(new Error('Timed out waiting for the remote access key payload'))
      }, STARTUP_TIMEOUT_MS)
      timer.unref?.()
      this.pendingKey = { requestId, resolve, reject, timer }
      try {
        this.sendCommand(active, {
          type: 'key.set',
          requestId,
          accessKey: toAccessKeyMaterial(this.accessKey),
        })
      } catch (error) {
        if (this.pendingKey?.requestId === requestId) this.pendingKey = null
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
      await waited
    })
    return this.getStatus()
  }

  /** 访问钥匙的载荷(二维码内容);没生成、或 Agent 还没回签好的载荷时为 null。 */
  async keyShow(): Promise<RemoteAccessKeyPayload | null> {
    return this.accessKeyPayload
  }

  /**
   * 作废访问钥匙:从 keystore 删掉,让 Agent 通知中继作废(凭这把钥匙连着的手机随之断开、
   * 以后不能再凭它恢复)。一次性二维码不受影响。
   */
  async keyRevoke(): Promise<RemoteAccessStatus> {
    await this.enqueue(async () => {
      this.rejectPendingKey(new Error('Access key revoked'))
      await deleteRemoteAccessKey()
      this.forgetAccessKey()
      const active = this.agent
      if (active && this.gateway) {
        try {
          this.sendCommand(active, { type: 'key.revoke', requestId: randomUUID() })
        } catch (error) {
          log('warn', 'remote-access', `key revoke command failed: ${this.safeMessage(error)}`)
        }
      }
      this.controllerViaKey = false
    })
    return this.getStatus()
  }

  private forgetAccessKey(): void {
    this.accessKey = null
    this.accessKeyPayload = null
    this.accessKeyCreatedAt = null
    this.accessKeyLastUsedAt = null
  }

  private requireAgent(): ActiveAgent {
    if (!this.agent || !this.gateway) throw new Error('Remote access is not running')
    return this.agent
  }

  /** 登录态变了(登录 / 退出):远程访问开着就重启 Agent,让它带上新的 token 注册。 */
  private async restartIfEnabled(): Promise<void> {
    if (settingsService.getSettings().general.remoteAccessEnabled !== true) return
    if (this.agent || this.gateway) await this.stopInner()
    // 「崩溃后同配置 sync 不自动复活」的守卫会挡住这次显式操作:清掉比较基准。
    this.lastStartKey = null
    await this.syncFromSettingsInner()
  }

  private forgetAccountToken(): void {
    this.accountToken = ''
    this.accountTokenRelay = ''
  }

  /** 向中继换 token 并记下问题码;失败时抛出的错误只含提示,不含响应内容。 */
  private async acquireToken(
    relayUrl: string,
    credentials: RelayAccountCredentials,
  ): Promise<void> {
    try {
      this.accountToken = (await loginToRelay(relayUrl, credentials)).token
      this.accountTokenRelay = relayUrl
      this.authIssue = null
    } catch (error) {
      this.forgetAccountToken()
      const issue: RelayAccountIssue =
        error instanceof RelayAccountError ? error.issue : 'relay-unreachable'
      if (issue === 'login-disabled') {
        // 探测与登录之间中继把登录关了:不算失败,照「不需要登录」走。
        this.relayAuth = 'off'
        this.authIssue = null
        return
      }
      this.authIssue = LOGIN_ISSUES[issue]
      throw new Error(LOGIN_MESSAGES[LOGIN_ISSUES[issue]])
    }
  }

  /**
   * 启动 Agent 前备好中继登录态,返回要写进 Agent 配置的 token(不需要时为空串)。
   * 中继没开登录 → 空;开了 → 用保存的账号换 token,没保存账号就报「需要登录」,
   * 不开网关、不起 Agent。/health 探测不到时不拦:交给 Agent 自己重试与 401 上报。
   */
  private async prepareAccountToken(relay: NormalizedRemoteRelay): Promise<string> {
    const health = await probeRelayHealth(relay.url)
    const auth = health.auth
    if (auth !== 'unknown') this.relayAuth = auth
    if (health.accessKey !== null) this.relaySupportsKey = health.accessKey
    if (this.relayAuth === 'off') {
      this.forgetAccountToken()
      this.authIssue = null
      return ''
    }
    const credentials = await loadRelayAccount()
    this.account = credentials?.username ?? null
    // 本进程里已经为中继登录过:token 30 天有效,不必每次启动都重登(服务端一次 PBKDF2 约百毫秒)。
    if (!this.accountToken || this.accountTokenRelay !== relay.url) {
      this.forgetAccountToken()
      if (!credentials) {
        if (this.relayAuth === 'required') {
          this.authIssue = 'login-required'
          throw new Error(LOGIN_MESSAGES['login-required'])
        }
        return ''
      }
      if (this.relayAuth === 'required') await this.acquireToken(relay.url, credentials)
      else {
        // 探测不到中继:先不带 token 起 Agent,它连不上会走原有报错,被要求登录会上报 401。
        return ''
      }
    }
    return this.accountToken
  }

  private async startInner(relay: NormalizedRemoteRelay, allowRelay: boolean): Promise<void> {
    this.error = null
    this.pairing = null
    this.pairingExpiresAt = null
    this.controllerEpoch = null
    this.controllerViaKey = false
    this.accessKeyLastUsedAt = null
    this.accessKeyPayload = null
    this.connectionMode = 'offline'
    this.state = 'starting'
    const bridgeToken = randomBytes(32).toString('base64url')
    const agentPath = this.resolveAgentPath()
    if (!existsSync(agentPath)) throw new Error(`Remote Agent binary not found: ${agentPath}`)
    // 登录态先于一切副作用:中继要登录而没登录时,网关与 Agent 都不起。
    const accountToken = await this.prepareAccountToken(relay)
    const identity = this.identity ?? (await getOrCreateRemoteDeviceIdentity())
    this.identity = identity
    this.bridgeToken = bridgeToken
    const rendererRoot = path.join(app.getAppPath(), 'dist', 'renderer')

    const gateway = await startWebUiGateway({
      port: 0,
      token: bridgeToken,
      protocol: 'http',
      bind: 'loopback',
      ipv6: false,
      rendererRoot,
      uploadsDir: path.join(resolveAppDataDir(), 'remote-web-uploads'),
      tokenCookieName: 'ea_remote_k',
      clientCookieName: 'ea_remote_cid',
      principalForRequest: () => 'teacher',
      surface: 'remote-web',
      allowedOrigins: [relay.origin],
      extraSecurityHeaders: remoteWebSecurityHeaders(this.inlineScriptHashes(rendererRoot)),
      // 中继以 /app/<deviceId>/ 前缀暴露远程面;dsh-im 代理据此映射重定向与 Cookie Path。
      externalBasePath: `/app/${identity.deviceId}`,
      // 实验申请页:外网申请人经中继的一次性链接,只能到设备上这两个固定路径。
      labApply: {
        catalog: () => labApplicationsService.catalog(),
        submit: async (body) => {
          const application = await labApplicationsService.submit(body)
          return { ok: true, id: application.id }
        },
      },
    })
    this.gateway = gateway

    try {
      const config: RemoteAgentConfig = {
        relayUrl: relay.url,
        gatewayUrl: `http://127.0.0.1:${gateway.port}`,
        bridgeToken,
        devicePrivateKey: identity.privateKey,
        deviceName: 'Education Advisor',
        allowRelay,
        // 中继没开登录时不带这个键:Agent 配置里不出现空的登录态字段。
        ...(accountToken ? { accountToken } : {}),
        // 已生成访问钥匙:Agent 每次注册后向中继登记(中继重启后靠它恢复)。
        ...(this.accessKey ? { accessKey: toAccessKeyMaterial(this.accessKey) } : {}),
      }
      const processHandle = spawn(agentPath, ['agent'], {
        shell: false,
        stdio: 'pipe',
        windowsHide: true,
      })
      const active: ActiveAgent = {
        process: processHandle,
        intentionalExit: false,
        failureReported: false,
        authReported: false,
        stderrTail: '',
        stderrTruncated: false,
      }
      this.agent = active
      this.attachAgentStreams(active)
      processHandle.stdin.on('error', (error) => {
        if (!active.intentionalExit) {
          log('warn', 'remote-access', `Agent stdin error: ${this.safeMessage(error)}`)
        }
      })
      processHandle.stdin.write(`${JSON.stringify(config)}\n`)
      this.state = 'online'
    } catch (error) {
      const gatewayToClose = this.gateway
      this.gateway = null
      this.agent = null
      await gatewayToClose?.close().catch(() => {})
      throw error
    }
  }

  private inlineScriptHashes(rendererRoot: string): string[] {
    try {
      const html = readFileSync(path.join(rendererRoot, 'index.html'), 'utf8').replace(
        /\r\n/g,
        '\n',
      )
      const lower = html.toLowerCase()
      const hashes: string[] = []
      let cursor = 0
      while (cursor < html.length) {
        const start = lower.indexOf('<script', cursor)
        if (start < 0) break
        const afterOpenName = lower[start + '<script'.length]
        if (afterOpenName && afterOpenName !== '>' && afterOpenName.trim() !== '') {
          cursor = start + '<script'.length
          continue
        }
        const openEnd = html.indexOf('>', start)
        if (openEnd < 0) break
        let closeStart = lower.indexOf('</script', openEnd + 1)
        while (closeStart >= 0) {
          const afterCloseName = lower[closeStart + '</script'.length]
          if (!afterCloseName || afterCloseName === '>' || afterCloseName.trim() === '') break
          closeStart = lower.indexOf('</script', closeStart + '</script'.length)
        }
        if (closeStart < 0) break
        const closeEnd = html.indexOf('>', closeStart)
        if (closeEnd < 0) break
        const openTag = html.slice(start, openEnd + 1)
        if (!/\bsrc\s*=/i.test(openTag)) {
          hashes.push(
            createHash('sha256')
              .update(html.slice(openEnd + 1, closeStart))
              .digest('base64'),
          )
        }
        cursor = closeEnd + 1
      }
      return hashes
    } catch {
      return []
    }
  }

  private resolveAgentPath(): string {
    const override = process.env.EA_REMOTE_AGENT_PATH?.trim()
    if (override) return path.resolve(override)
    const binary = process.platform === 'win32' ? 'ea-remote.exe' : 'ea-remote'
    if (app.isPackaged) return path.join(process.resourcesPath, 'ea-remote', binary)
    return path.join(app.getAppPath(), 'resources', 'ea-remote', binary)
  }

  private attachAgentStreams(active: ActiveAgent): void {
    let stdoutTail = ''
    active.process.stdout.setEncoding('utf8')
    active.process.stdout.on('data', (chunk: string) => {
      stdoutTail += chunk
      if (Buffer.byteLength(stdoutTail) > STDOUT_LINE_LIMIT_BYTES && !stdoutTail.includes('\n')) {
        stdoutTail = stdoutTail.slice(-1024)
        return
      }
      let newline = stdoutTail.indexOf('\n')
      while (newline >= 0) {
        const line = stdoutTail.slice(0, newline).trim()
        stdoutTail = stdoutTail.slice(newline + 1)
        if (line) this.handleAgentLine(active, line)
        newline = stdoutTail.indexOf('\n')
      }
      if (Buffer.byteLength(stdoutTail) > STDOUT_LINE_LIMIT_BYTES) stdoutTail = ''
    })
    active.process.stderr.setEncoding('utf8')
    active.process.stderr.on('data', (chunk: string) => {
      const remaining = STDERR_LIMIT_BYTES - Buffer.byteLength(active.stderrTail)
      if (remaining <= 0) {
        active.stderrTruncated = true
        return
      }
      const accepted = Buffer.from(chunk).subarray(0, remaining).toString('utf8')
      active.stderrTail += accepted
      if (Buffer.byteLength(chunk) > remaining) active.stderrTruncated = true
    })
    active.process.on('error', (error) => {
      this.reportAgentFailure(active, `Agent process error: ${errText(error)}`)
    })
    active.process.on('exit', (code, signal) => {
      if (active.intentionalExit) return
      this.reportAgentFailure(active, `Agent exited (code=${code}, signal=${signal})`)
    })
  }

  private handleAgentLine(active: ActiveAgent, line: string): void {
    if (this.agent !== active) return
    let event: RemoteAgentEvent
    try {
      event = JSON.parse(line) as RemoteAgentEvent
    } catch {
      log('warn', 'remote-access', 'Agent emitted an invalid stdout line')
      return
    }
    if (
      !isRecord(event) ||
      !['status', 'pairing', 'log', 'auth', 'apply', 'key'].includes(String(event.type))
    )
      return
    if (event.type === 'log') {
      if (typeof event.message === 'string') {
        log('warn', 'remote-access', `Agent: ${this.safeMessage(event.message).slice(0, 500)}`)
      }
      return
    }
    if (event.type === 'auth') {
      this.handleAgentAuthRejection(active)
      return
    }
    if (event.type === 'key') {
      // 作废的应答:载荷随之作废。
      if (event.key === null) {
        this.accessKeyPayload = null
        const pending = this.pendingKey
        if (pending && pending.requestId === event.requestId) {
          this.pendingKey = null
          clearTimeout(pending.timer)
          pending.reject(new Error('Access key revoked while it was being created'))
        }
        return
      }
      // 只认本机设备的、形状完整的载荷:中继发来的别的一律不理。
      if (!isAccessKeyPayload(event.key) || event.key.deviceId !== this.identity?.deviceId) return
      this.accessKeyPayload = event.key
      const pending = this.pendingKey
      // Agent 启动时回的载荷不带请求号;只要正有生成请求在等,就用它交差。
      if (pending && (event.requestId === undefined || pending.requestId === event.requestId)) {
        this.pendingKey = null
        clearTimeout(pending.timer)
        pending.resolve(event.key)
      }
      return
    }
    if (event.type === 'apply') {
      const pending = this.pendingApply
      // 只认在途的那一次请求、且是本机设备的载荷:中继发来的别的一律不理。
      if (
        !pending ||
        pending.requestId !== event.requestId ||
        !isApplyPayload(event.apply) ||
        event.apply.deviceId !== this.identity?.deviceId
      ) {
        return
      }
      this.pendingApply = null
      clearTimeout(pending.timer)
      pending.resolve(event.apply)
      return
    }
    if (event.type === 'pairing') {
      if (!isPairingPayload(event.pairing)) return
      this.pairing = event.pairing
      this.pairingExpiresAt = pairingExpiryMillis(event.pairing.exp)
      this.state = 'pairing'
      this.error = null
      const pending = this.pendingPairing
      if (pending) {
        this.pendingPairing = null
        clearTimeout(pending.timer)
        pending.resolve(event.pairing)
      }
      return
    }
    if (!isRecord(event.status)) return
    const status = event.status
    // Agent 每次发来的是整份状态快照,Go 的 omitempty 把零值字段整个省略——它从不发 null。
    // 所以「字段不在」就是「没有」:只在显式 null 时才清的话,重连成功后旧报错会一直挂着,
    // 控制者断开后「一键断开」按钮也一直可点。
    if (status.state !== undefined) {
      if (
        status.state === 'disabled' ||
        status.state === 'starting' ||
        status.state === 'online' ||
        status.state === 'pairing' ||
        status.state === 'controlled' ||
        status.state === 'error'
      ) {
        this.state = status.state
      }
    }
    this.pairing = isPairingPayload(status.pairing) ? status.pairing : null
    this.pairingExpiresAt =
      typeof status.pairingExpiresAt === 'number' && status.pairingExpiresAt > 0
        ? pairingExpiryMillis(status.pairingExpiresAt)
        : null
    this.controllerEpoch =
      typeof status.controllerEpoch === 'number' ? status.controllerEpoch : null
    if (isConnectionMode(status.connectionMode)) this.connectionMode = status.connectionMode
    this.error = typeof status.error === 'string' ? this.safeMessage(status.error) : null
    // 访问钥匙的「上次使用」与「凭钥匙连接」同理:字段不在就是没有。
    const accessKey = isRecord(status.accessKey) ? status.accessKey : null
    this.accessKeyCreatedAt =
      typeof accessKey?.createdAt === 'number' && accessKey.createdAt > 0
        ? unixMillis(accessKey.createdAt)
        : null
    this.accessKeyLastUsedAt =
      typeof accessKey?.lastUsedAt === 'number' && accessKey.lastUsedAt > 0
        ? unixMillis(accessKey.lastUsedAt)
        : null
    this.controllerViaKey = status.controllerViaKey === true
    if (this.state === 'controlled' && this.controllerEpoch === null) this.state = 'online'
    if (this.state === 'pairing' && !this.pairing) this.state = 'online'
  }

  /**
   * Agent 注册设备时被中继以 401 拒绝:手里的 token 作废了(过期、中继重启丢了内存 token,
   * 或中继刚开启登录)。丢掉它、重新登录一次、重启 Agent。同一个 Agent 进程只处理一次——
   * 它会按退避一遍遍重试同一个 token。自动重登过一次还被拒就停下来报错,不无限重启。
   */
  private handleAgentAuthRejection(active: ActiveAgent): void {
    if (active.authReported || this.agent !== active) return
    active.authReported = true
    void this.enqueue(async () => {
      if (this.agent !== active) return
      this.relayAuth = 'required'
      this.forgetAccountToken()
      if (this.authRetrySpent) {
        await this.stopInner()
        this.state = 'error'
        this.error = LOGIN_MESSAGES['invalid-credentials']
        this.authIssue = 'invalid-credentials'
        // 与崩溃同一口径:同配置的 sync 不自动复活,等老师显式「开始」或重新登录。
        this.lastStartKey = this.configKey()
        return
      }
      this.authRetrySpent = true
      await this.stopInner()
      await this.syncFromSettingsInner()
    })
  }

  private reportAgentFailure(active: ActiveAgent, message: string): void {
    if (active.failureReported || active.intentionalExit || this.agent !== active) return
    active.failureReported = true
    const stderr = redactSecrets(active.stderrTail, this.secretValues()).trim()
    const detail = stderr ? `${message}; stderr: ${stderr}` : message
    log('error', 'remote-access', redactSecrets(detail, this.secretValues()).slice(0, 500))
    void this.enqueue(async () => {
      if (this.agent !== active) return
      this.agent = null
      const gateway = this.gateway
      this.gateway = null
      this.rejectPendingPairing(new Error('Remote Agent stopped while pairing'))
      this.rejectPendingApply(new Error('Remote Agent stopped while creating an apply link'))
      this.pairing = null
      this.pairingExpiresAt = null
      this.controllerEpoch = null
      this.controllerViaKey = false
      this.accessKeyLastUsedAt = null
      this.accessKeyPayload = null
      this.connectionMode = 'offline'
      this.state = 'error'
      this.error = this.safeMessage(message)
      await gateway?.close().catch(() => {})
    })
  }

  private async stopInner(): Promise<void> {
    this.rejectPendingPairing(new Error('Remote access stopped while pairing'))
    this.rejectPendingApply(new Error('Remote access stopped while creating an apply link'))
    this.rejectPendingKey(new Error('Remote access stopped while creating the access key'))
    const active = this.agent
    this.agent = null
    const gateway = this.gateway
    this.gateway = null
    try {
      if (active) await this.terminateAgent(active)
    } finally {
      await gateway?.close().catch((error) => {
        log('warn', 'remote-access', `gateway close failed: ${this.safeMessage(error)}`)
      })
      this.pairing = null
      this.pairingExpiresAt = null
      this.controllerEpoch = null
      this.controllerViaKey = false
      this.accessKeyLastUsedAt = null
      this.accessKeyPayload = null
      this.connectionMode = 'offline'
      this.bridgeToken = ''
      this.state = 'disabled'
      if (!active) this.error = null
    }
  }

  private async terminateAgent(active: ActiveAgent): Promise<void> {
    active.intentionalExit = true
    try {
      this.sendCommand(active, { type: 'revoke' })
      await this.waitForExit(active, AGENT_STOP_GRACE_MS)
      if (this.isRunning(active)) {
        this.sendCommand(active, { type: 'shutdown' })
        await this.waitForExit(active, AGENT_STOP_GRACE_MS)
      }
      if (this.isRunning(active)) {
        active.process.kill()
        await this.waitForExit(active, AGENT_STOP_GRACE_MS)
      }
      if (this.isRunning(active)) {
        active.process.kill('SIGKILL')
        await this.waitForExit(active, AGENT_STOP_GRACE_MS)
      }
    } catch (error) {
      log('warn', 'remote-access', `Agent stop failed: ${this.safeMessage(error)}`)
    } finally {
      active.process.stdin.destroy()
      active.process.stdout.destroy()
      active.process.stderr.destroy()
    }
  }

  private isRunning(active: ActiveAgent): boolean {
    return active.process.exitCode == null && active.process.signalCode == null
  }

  private waitForExit(active: ActiveAgent, timeoutMs: number): Promise<void> {
    if (!this.isRunning(active)) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        active.process.off('exit', onExit)
        resolve()
      }, timeoutMs)
      timer.unref?.()
      const onExit = () => {
        clearTimeout(timer)
        resolve()
      }
      active.process.once('exit', onExit)
    })
  }

  private sendCommand(active: ActiveAgent, command: RemoteAgentCommand): void {
    if (!this.isRunning(active)) throw new Error('Remote Agent is not running')
    active.process.stdin.write(`${JSON.stringify(command)}\n`)
  }

  private rejectPendingPairing(error: Error): void {
    const pending = this.pendingPairing
    if (!pending) return
    this.pendingPairing = null
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  private rejectPendingApply(error: Error): void {
    const pending = this.pendingApply
    if (!pending) return
    this.pendingApply = null
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  private rejectPendingKey(error: Error): void {
    const pending = this.pendingKey
    if (!pending) return
    this.pendingKey = null
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  private secretValues(): string[] {
    const values = [
      this.bridgeToken,
      this.identity?.privateKey ?? '',
      this.pairing?.code ?? '',
      this.accountToken,
      this.accessKey?.code ?? '',
      this.accessKey?.hostPrivateKey ?? '',
      this.accessKeyPayload?.code ?? '',
    ]
    return values.filter((value): value is string => Boolean(value))
  }

  private safeMessage(value: unknown): string {
    return redactSecrets(errText(value), this.secretValues()).slice(0, 500)
  }
}

export const remoteAccessService = new RemoteAccessService()
