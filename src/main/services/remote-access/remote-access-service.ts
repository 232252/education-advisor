import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type {
  RemoteAccessStatus,
  RemoteAgentCommand,
  RemoteAgentConfig,
  RemoteAgentEvent,
  RemoteConnectionMode,
  RemotePairingPayload,
} from '@shared/remote-protocol'
import { REMOTE_DEFAULT_RELAY } from '@shared/remote-protocol'
import { app } from 'electron'
import { errText } from '../../utils/err-text'
import { log } from '../../utils/logger'
import { resolveAppDataDir } from '../paths'
import { settingsService } from '../settings-service'
import { type GatewayHandle, startWebUiGateway } from '../webui/gateway'
import { remoteWebSecurityHeaders } from '../webui/security'
import {
  deleteRemoteDeviceIdentity,
  getOrCreateRemoteDeviceIdentity,
  type RemoteDeviceIdentity,
} from './device-identity'
import {
  allowsInsecureRemoteRelay,
  type NormalizedRemoteRelay,
  normalizeRemoteRelayUrl,
} from './relay-url'

const STARTUP_TIMEOUT_MS = 10_000
const AGENT_STOP_GRACE_MS = 600
const STDERR_LIMIT_BYTES = 4096
const STDOUT_LINE_LIMIT_BYTES = 64 * 1024

type RemoteState = RemoteAccessStatus['state']

function officialRelay(): NormalizedRemoteRelay {
  return { url: REMOTE_DEFAULT_RELAY, origin: new URL(REMOTE_DEFAULT_RELAY).origin }
}

interface ActiveAgent {
  process: ChildProcessWithoutNullStreams
  intentionalExit: boolean
  failureReported: boolean
  stderrTail: string
  stderrTruncated: boolean
}

interface PendingPairing {
  requestId: string
  resolve: (payload: RemotePairingPayload) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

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

function isConnectionMode(value: unknown): value is RemoteConnectionMode {
  return value === 'p2p' || value === 'turn' || value === 'relay' || value === 'offline'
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
  private operation: Promise<void> = Promise.resolve()
  private lastStartKey: string | null = null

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
    }
  }

  async init(): Promise<void> {
    await this.syncFromSettings()
  }

  async start(): Promise<void> {
    await this.enqueue(async () => {
      settingsService.update('general.remoteAccessEnabled', true)
      // An explicit start is the user's retry action after an Agent crash.
      this.lastStartKey = null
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
      this.identity = null
      this.lastStartKey = null
      this.error = null
    })
  }

  async syncFromSettings(): Promise<void> {
    await this.enqueue(() => this.syncFromSettingsInner())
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
    if (this.lastStartKey !== null && this.lastStartKey !== key) await this.stopInner()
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
      this.connectionMode = 'offline'
      if (wasRunning) this.state = 'online'
      this.error = null
    })
  }

  private requireAgent(): ActiveAgent {
    if (!this.agent || !this.gateway) throw new Error('Remote access is not running')
    return this.agent
  }

  private async startInner(relay: NormalizedRemoteRelay, allowRelay: boolean): Promise<void> {
    this.error = null
    this.pairing = null
    this.pairingExpiresAt = null
    this.controllerEpoch = null
    this.connectionMode = 'offline'
    this.state = 'starting'
    const bridgeToken = randomBytes(32).toString('base64url')
    const agentPath = this.resolveAgentPath()
    if (!existsSync(agentPath)) throw new Error(`Remote Agent binary not found: ${agentPath}`)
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
    if (!isRecord(event) || !['status', 'pairing', 'log'].includes(String(event.type))) return
    if (event.type === 'log') {
      if (typeof event.message === 'string') {
        log('warn', 'remote-access', `Agent: ${this.safeMessage(event.message).slice(0, 500)}`)
      }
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
    if (status.pairing === null) {
      this.pairing = null
      this.pairingExpiresAt = null
    } else if (isPairingPayload(status.pairing)) {
      this.pairing = status.pairing
      this.pairingExpiresAt = pairingExpiryMillis(status.pairing.exp)
    }
    if (typeof status.pairingExpiresAt === 'number' || status.pairingExpiresAt === null) {
      this.pairingExpiresAt =
        status.pairingExpiresAt === null ? null : pairingExpiryMillis(status.pairingExpiresAt)
    }
    if (typeof status.controllerEpoch === 'number' || status.controllerEpoch === null) {
      this.controllerEpoch = status.controllerEpoch
    }
    if (isConnectionMode(status.connectionMode)) this.connectionMode = status.connectionMode
    if (typeof status.error === 'string' || status.error === null) {
      this.error = status.error === null ? null : this.safeMessage(status.error)
    }
    if (this.state === 'controlled' && this.controllerEpoch === null) this.state = 'online'
    if (this.state === 'pairing' && !this.pairing) this.state = 'online'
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
      this.pairing = null
      this.pairingExpiresAt = null
      this.controllerEpoch = null
      this.connectionMode = 'offline'
      this.state = 'error'
      this.error = this.safeMessage(message)
      await gateway?.close().catch(() => {})
    })
  }

  private async stopInner(): Promise<void> {
    this.rejectPendingPairing(new Error('Remote access stopped while pairing'))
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

  private secretValues(): string[] {
    const values = [this.bridgeToken, this.identity?.privateKey ?? '', this.pairing?.code ?? '']
    return values.filter((value): value is string => Boolean(value))
  }

  private safeMessage(value: unknown): string {
    return redactSecrets(errText(value), this.secretValues()).slice(0, 500)
  }
}

export const remoteAccessService = new RemoteAccessService()
