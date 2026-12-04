import { EventEmitter } from 'node:events'
import { createPrivateKey } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { RemotePairingPayload } from '@shared/remote-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  startGateway: vi.fn(),
  closeGateway: vi.fn(async () => {}),
  getSettings: vi.fn(),
  updateSetting: vi.fn(),
  getSecret: vi.fn(),
  setSecret: vi.fn(),
  deleteSecret: vi.fn(),
  keystoreReady: vi.fn(async () => {}),
  keystoreFlush: vi.fn(async () => {}),
  log: vi.fn(),
  exitOnRevoke: false,
  appPath: '',
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => 'C:/userData'), getAppPath: vi.fn(() => mocks.appPath), isPackaged: false },
  safeStorage: { isEncryptionAvailable: vi.fn(() => true) },
}))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings, update: mocks.updateSetting },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: {
    ready: mocks.keystoreReady,
    flush: mocks.keystoreFlush,
    getSecret: mocks.getSecret,
    setSecret: mocks.setSecret,
    deleteSecret: mocks.deleteSecret,
  },
}))
vi.mock('../../src/main/services/paths', () => ({
  resolveAppDataDir: vi.fn(() => 'C:/app-data'),
}))
vi.mock('../../src/main/services/webui/gateway', () => ({
  startWebUiGateway: mocks.startGateway,
}))
vi.mock('../../src/main/utils/logger', () => ({ log: mocks.log }))

import { RemoteAccessService } from '../../src/main/services/remote-access/remote-access-service'

class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  stdinWrites: string[] = []
  exitOnRevoke = mocks.exitOnRevoke
  kill = vi.fn((signal: NodeJS.Signals = 'SIGTERM') => {
    this.signalCode = signal
    this.exitCode = null
    queueMicrotask(() => this.emit('exit', null, signal))
    return true
  })

  constructor() {
    super()
    this.stdin.on('data', (chunk: Buffer) => {
      const line = String(chunk)
      this.stdinWrites.push(line)
      if (this.exitOnRevoke && line.includes('"revoke"')) {
        this.exitCode = 0
        queueMicrotask(() => this.emit('exit', 0, null))
      }
    })
  }

  emitStdout(value: unknown): void {
    this.stdout.write(`${JSON.stringify(value)}\n`)
  }
}

const tmp = fileTmpDir()
const agentPath = path.join(tmp, 'ea-remote-test')
mkdirSync(tmp, { recursive: true })
writeFileSync(agentPath, 'test')

let child: FakeChild
let settings: { general: Record<string, unknown> }
let service: RemoteAccessService

function gatewayOptions() {
  return mocks.startGateway.mock.calls.at(-1)?.[0] as Record<string, unknown>
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.exitOnRevoke = false
  delete process.env.EA_REMOTE_ALLOW_INSECURE_RELAY
  process.env.EA_REMOTE_AGENT_PATH = agentPath
  mocks.appPath = tmp
  const rendererRoot = path.join(tmp, 'dist', 'renderer')
  mkdirSync(rendererRoot, { recursive: true })
  writeFileSync(
    path.join(rendererRoot, 'index.html'),
    '<html><head><script>window.__theme = "light"</script></head><body></body></html>',
  )
  settings = {
    general: {
      remoteAccessEnabled: false,
      // 默认夹具走「自部署」:下面多数用例断言的是自填地址;开关本身另有两例专门覆盖。
      remoteRelaySelfHosted: true,
      remoteRelayUrl: 'https://relay.example/',
      remoteAccessAllowRelay: true,
    },
  }
  mocks.getSettings.mockImplementation(() => settings)
  mocks.updateSetting.mockImplementation((key: string, value: unknown) => {
    const field = key.split('.').at(-1)
    if (field) settings.general[field] = value
  })
  mocks.getSecret.mockReturnValue(undefined)
  mocks.startGateway.mockImplementation(async () => ({ port: 43123, close: mocks.closeGateway }))
  child = new FakeChild()
  mocks.spawn.mockImplementation(() => child)
  service = new RemoteAccessService()
})

afterEach(async () => {
  child.exitOnRevoke = true
  await service.shutdown()
  delete process.env.EA_REMOTE_AGENT_PATH
  delete process.env.EA_REMOTE_ALLOW_INSECURE_RELAY
})

describe('RemoteAccessService', () => {
  it('默认关闭：不生成密钥、不启动网关或 Agent', async () => {
    await service.init()
    expect(service.getStatus()).toMatchObject({ enabled: false, state: 'disabled', deviceId: null })
    expect(mocks.startGateway).not.toHaveBeenCalled()
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(mocks.setSecret).not.toHaveBeenCalled()
  })

  it('启动独立 loopback 网关，固定 teacher/remote-web，只信任中心 origin 并注入 CSP', async () => {
    settings.general.remoteAccessEnabled = true
    await service.start()

    const options = gatewayOptions()
    expect(options).toMatchObject({
      port: 0,
      protocol: 'http',
      bind: 'loopback',
      ipv6: false,
      surface: 'remote-web',
      allowedOrigins: ['https://relay.example'],
      tokenCookieName: 'ea_remote_k',
      clientCookieName: 'ea_remote_cid',
    })
    expect(options).not.toHaveProperty('ownerToken')
    expect(options.uploadsDir).toBe(path.join('C:/app-data', 'remote-web-uploads'))
    // 远程面的页面挂在中继的 /app/<deviceId>/ 下；连接中心代理据此映射重定向与 Cookie Path，
    // 否则浏览器会被带到中继的 404（中继只按 /app/<id>/… 路由）。
    expect(options.externalBasePath).toBe(`/app/${service.getStatus().deviceId}`)
    expect(options.externalBasePath).toMatch(/^\/app\/[A-Za-z0-9_-]{43}$/)
    expect((options.principalForRequest as () => string)()).toBe('teacher')
    const csp = (options.extraSecurityHeaders as Record<string, string>)['Content-Security-Policy']
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("connect-src 'self'")
    expect(csp).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/)
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(mocks.spawn).toHaveBeenCalledWith(agentPath, ['agent'], expect.objectContaining({ shell: false }))

    const config = JSON.parse(child.stdinWrites[0]) as Record<string, unknown>
    expect(config.gatewayUrl).toBe('http://127.0.0.1:43123')
    expect(config.bridgeToken).toBe(options.token)
    expect(config.relayUrl).toBe('https://relay.example')
    expect(config.allowRelay).toBe(true)
    expect(() =>
      createPrivateKey({
        key: Buffer.from(String(config.devicePrivateKey), 'base64url'),
        format: 'der',
        type: 'pkcs8',
      }),
    ).not.toThrow()
    expect(service.getStatus().deviceId).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('start/stop 竞态：停止等待在途启动，先 revoke 再关闭网关', async () => {
    settings.general.remoteAccessEnabled = true
    mocks.exitOnRevoke = true
    child.exitOnRevoke = true
    let resolveGateway!: (value: { port: number; close: () => Promise<void> }) => void
    mocks.startGateway.mockImplementationOnce(
      () => new Promise((resolve) => { resolveGateway = resolve }),
    )
    const starting = service.start()
    const stopping = service.stop()
    await flush()
    resolveGateway({ port: 43123, close: mocks.closeGateway })
    await Promise.all([starting, stopping])

    expect(JSON.parse(child.stdinWrites.at(-1) ?? '{}')).toEqual({ type: 'revoke' })
    expect(mocks.closeGateway).toHaveBeenCalledTimes(1)
    expect(service.getStatus()).toMatchObject({ enabled: false, state: 'disabled' })
  })

  it('逐行解析 stdout：pairing 返回二维码，status 更新 controlled 与连接方式', async () => {
    settings.general.remoteAccessEnabled = true
    await service.start()
    const payload: RemotePairingPayload = {
      v: 1,
      relay: 'https://relay.example',
      deviceId: service.getStatus().deviceId ?? 'device',
      pub: 'public',
      eph: 'ephemeral',
      sig: 'signature',
      code: 'one-time-code',
      exp: Date.now() + 60_000,
    }
    const pairing = service.pair()
    await flush()
    expect(service.getStatus().state).toBe('pairing')
    child.emitStdout({ type: 'pairing', pairing: payload })
    await expect(pairing).resolves.toEqual(payload)

    child.emitStdout({
      type: 'status',
      status: {
        state: 'controlled',
        controllerEpoch: 3,
        connectionMode: 'p2p',
        pairing: null,
        pairingExpiresAt: null,
        error: null,
      },
    })
    expect(service.getStatus()).toMatchObject({
      state: 'controlled',
      controllerEpoch: 3,
      connectionMode: 'p2p',
      pairing: null,
    })
  })

  it('pairing.exp 秒与毫秒统一为毫秒状态，过期后清除二维码', async () => {
    settings.general.remoteAccessEnabled = true
    await service.start()
    const expired: RemotePairingPayload = {
      v: 1,
      relay: 'https://relay.example',
      deviceId: service.getStatus().deviceId ?? 'device',
      pub: 'public',
      eph: 'ephemeral',
      sig: 'signature',
      code: 'expired-code',
      exp: Math.floor(Date.now() / 1000) - 1,
    }
    child.emitStdout({ type: 'pairing', pairing: expired })
    expect(service.getStatus()).toMatchObject({ state: 'online', pairing: null, pairingExpiresAt: null })

    child.emitStdout({
      type: 'status',
      status: { state: 'pairing', pairing: expired, pairingExpiresAt: expired.exp },
    })
    expect(service.getStatus()).toMatchObject({ state: 'online', pairing: null, pairingExpiresAt: null })
  })

  it('revoke 发送命令并清除本地控制器/配对状态', async () => {
    settings.general.remoteAccessEnabled = true
    await service.start()
    child.emitStdout({
      type: 'status',
      status: { state: 'controlled', controllerEpoch: 2, connectionMode: 'relay' },
    })
    await service.revoke()
    expect(JSON.parse(child.stdinWrites.at(-1) ?? '{}')).toEqual({ type: 'revoke' })
    expect(service.getStatus()).toMatchObject({
      state: 'online',
      controllerEpoch: null,
      connectionMode: 'offline',
    })
  })

  it('非法 relay 保持 error；仅显式 env 允许本地 HTTP', async () => {
    settings.general.remoteAccessEnabled = true
    settings.general.remoteRelayUrl = 'http://relay.example'
    await service.start()
    expect(service.getStatus()).toMatchObject({ state: 'error', enabled: true })
    expect(mocks.startGateway).not.toHaveBeenCalled()

    process.env.EA_REMOTE_ALLOW_INSECURE_RELAY = '1'
    await service.start()
    expect(service.getStatus().state).toBe('online')
    expect(gatewayOptions().allowedOrigins).toEqual(['http://relay.example'])
  })

  /** Agent 最近一次收到的启动配置里的中继地址(重启后 spawn 会给出新的子进程)。 */
  function agentRelay(): string | undefined {
    for (let index = child.stdinWrites.length - 1; index >= 0; index -= 1) {
      const parsed = JSON.parse(child.stdinWrites[index]) as Record<string, unknown>
      if (typeof parsed.relayUrl === 'string') return parsed.relayUrl
    }
    return undefined
  }

  it('「自部署中继」关着一律走官方中继，设置里残留的自填地址不生效', async () => {
    settings.general.remoteAccessEnabled = true
    settings.general.remoteRelaySelfHosted = false
    await service.start()
    expect(service.getStatus()).toMatchObject({
      state: 'online',
      relayUrl: 'https://ea.qdzwwqd.top',
    })
    expect(agentRelay()).toBe('https://ea.qdzwwqd.top')
    expect(gatewayOptions().allowedOrigins).toEqual(['https://ea.qdzwwqd.top'])
  })

  it('设置里没有 remoteRelaySelfHosted 这个键(旧版设置)时同样走官方中继', async () => {
    settings.general.remoteAccessEnabled = true
    delete settings.general.remoteRelaySelfHosted
    await service.start()
    expect(agentRelay()).toBe('https://ea.qdzwwqd.top')
  })

  it('拨动开关即换中继：开 → 用自填地址；地址非法时报错，不偷偷回落到官方中继', async () => {
    settings.general.remoteAccessEnabled = true
    settings.general.remoteRelaySelfHosted = false
    mocks.exitOnRevoke = true
    // 真实进程停止后 stdio 会被销毁,重启拿到的是新进程;夹具照此每次 spawn 新建。
    mocks.spawn.mockImplementation(() => {
      child = new FakeChild()
      return child
    })
    await service.start()
    expect(agentRelay()).toBe('https://ea.qdzwwqd.top')

    settings.general.remoteRelaySelfHosted = true
    await service.syncFromSettings()
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    expect(agentRelay()).toBe('https://relay.example')
    expect(gatewayOptions().allowedOrigins).toEqual(['https://relay.example'])
    expect(service.getStatus()).toMatchObject({ state: 'online', relayUrl: 'https://relay.example' })

    settings.general.remoteRelayUrl = 'not-a-url'
    await service.syncFromSettings()
    expect(service.getStatus()).toMatchObject({
      state: 'error',
      enabled: true,
      relayUrl: '',
      error: 'remoteRelayUrl must be an absolute HTTPS URL',
    })
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    expect(mocks.closeGateway).toHaveBeenCalledTimes(2)
  })

  it('Agent 崩溃可观测且同配置 sync 不自动重启', async () => {
    settings.general.remoteAccessEnabled = true
    await service.start()
    const token = String(gatewayOptions().token)
    const config = JSON.parse(child.stdinWrites[0]) as { devicePrivateKey: string }
    child.stderr.write(`token=${token} key=${config.devicePrivateKey}\n`)
    child.emit('exit', 7, null)
    await flush()

    expect(service.getStatus().state).toBe('error')
    expect(mocks.closeGateway).toHaveBeenCalledTimes(1)
    const logs = mocks.log.mock.calls.flat().join(' ')
    expect(logs).not.toContain(token)
    expect(logs).not.toContain(config.devicePrivateKey)
    await service.syncFromSettings()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })
})
