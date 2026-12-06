import { EventEmitter } from 'node:events'
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { RemoteAccessKeyPayload, RemotePairingPayload } from '@shared/remote-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteAccessKey as StoredRemoteAccessKey } from '../../src/main/services/remote-access/access-key'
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
  fetch: vi.fn(),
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
// 实验申请服务会拉起 EAA 桥接层;这里只关心网关装配时拿到了它的两个入口。
vi.mock('../../src/main/services/lab/applications-service', () => ({
  labApplicationsService: { catalog: vi.fn(), submit: vi.fn() },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: mocks.log }))

import { RemoteAccessService } from '../../src/main/services/remote-access/remote-access-service'

const ACCOUNT_USER_KEY = 'ea-remote-account-user-v1'
const ACCOUNT_PASSWORD_KEY = 'ea-remote-account-password-v1'
const ACCESS_KEY = 'ea-remote-access-key-v1'
const TOKEN = 'token-0123456789abcdef0123456789abcdef01234567'

function httpResult(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

/** 中继替身:按路径回固定响应;数字表示「只回这个状态码」。 */
function relayFetch(routes: Record<string, number | unknown>) {
  return vi.fn(async (input: string | URL) => {
    const route = routes[new URL(String(input)).pathname]
    return httpResult(
      typeof route === 'number' ? route : 200,
      typeof route === 'number' ? { error: 'stub' } : route,
    )
  })
}

/** 只看中继账号这两项(设备私钥另有自己的用例)。 */
function accountSecrets(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(secrets).filter(([key]) => key === ACCOUNT_USER_KEY || key === ACCOUNT_PASSWORD_KEY),
  )
}

function requestedPaths(): string[] {
  return mocks.fetch.mock.calls.map(([input]) => new URL(String(input)).pathname)
}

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
let secrets: Record<string, string>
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
  vi.stubGlobal('fetch', mocks.fetch)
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
  // 默认中继没开登录:已有用例断言的是网关与 Agent 的装配。
  mocks.fetch.mockImplementation(relayFetch({ '/health': { status: 'ok', auth: 'off' } }))
  secrets = {}
  mocks.getSecret.mockImplementation((key: string) => secrets[key])
  mocks.setSecret.mockImplementation((key: string, value: string) => {
    secrets[key] = value
  })
  mocks.deleteSecret.mockImplementation((key: string) => {
    delete secrets[key]
  })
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
  mocks.startGateway.mockImplementation(async () => ({ port: 43123, close: mocks.closeGateway }))
  child = new FakeChild()
  mocks.spawn.mockImplementation(() => child)
  service = new RemoteAccessService()
})

afterEach(async () => {
  child.exitOnRevoke = true
  await service.shutdown()
  vi.unstubAllGlobals()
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

  it('Agent 的状态是整份快照：Go 把零值字段整个省略，字段不在就是「没有」', async () => {
    settings.general.remoteAccessEnabled = true
    await service.start()
    // 照 Go 侧 setStatus 的真实形状(omitempty):有值才带字段,绝不会发 null。
    child.emitStdout({
      type: 'status',
      status: {
        enabled: true,
        state: 'online',
        connectionMode: 'offline',
        error: 'failed to ping: use of closed network connection',
      },
    })
    expect(service.getStatus()).toMatchObject({
      state: 'online',
      connectionMode: 'offline',
      error: 'failed to ping: use of closed network connection',
    })
    // 重连成功后的下一条状态里没有 error 字段:旧报错必须跟着消失。
    child.emitStdout({ type: 'status', status: { enabled: true, state: 'online', connectionMode: 'relay' } })
    expect(service.getStatus()).toMatchObject({ state: 'online', connectionMode: 'relay', error: null })

    child.emitStdout({
      type: 'status',
      status: { enabled: true, state: 'controlled', controllerEpoch: 5, connectionMode: 'relay' },
    })
    expect(service.getStatus()).toMatchObject({ state: 'controlled', controllerEpoch: 5 })
    // 控制者断开:epoch 回到 0,Go 不带这个字段——留着旧值的话「一键断开」按钮一直可点。
    child.emitStdout({ type: 'status', status: { enabled: true, state: 'online', connectionMode: 'offline' } })
    expect(service.getStatus()).toMatchObject({ state: 'online', controllerEpoch: null })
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

  it('已在跑时再点「开始」不会再起第二个 Agent(两个 Agent 会抢同一条控制连接)', async () => {
    settings.general.remoteAccessEnabled = true
    await service.start()
    await service.start()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(mocks.startGateway).toHaveBeenCalledTimes(1)
    expect(service.getStatus()).toMatchObject({ state: 'online' })
  })

  describe('中继账号登录', () => {
    const loginRequired = { '/health': { status: 'ok', auth: 'required' } }
    const tokenRoute = { token: TOKEN, expiresAt: 1893456000 }
    /** 每次 spawn 给一个新进程,且收到 revoke 就退出(与真实 Agent 一致)。 */
    function respawnOnEachSpawn(): void {
      mocks.exitOnRevoke = true
      mocks.spawn.mockImplementation(() => {
        child = new FakeChild()
        return child
      })
    }

    it('中继没开登录:只探测 /health,不调登录接口,Agent 配置里没有 accountToken', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      expect(requestedPaths()).toEqual(['/health'])
      expect(JSON.parse(child.stdinWrites[0] ?? '{}')).not.toHaveProperty('accountToken')
      expect(service.getStatus()).toMatchObject({ state: 'online', relayAuth: 'off', account: null, authIssue: null })
    })

    it('中继要求登录而没保存账号:报「需要登录」,不开网关、不起 Agent,也不去试登录接口', async () => {
      settings.general.remoteAccessEnabled = true
      mocks.fetch.mockImplementation(relayFetch(loginRequired))
      await service.start()
      const status = service.getStatus()
      expect(status).toMatchObject({
        state: 'error',
        enabled: true,
        relayAuth: 'required',
        account: null,
        authIssue: 'login-required',
      })
      expect(status.error).toContain('中继账号')
      expect(mocks.startGateway).not.toHaveBeenCalled()
      expect(mocks.spawn).not.toHaveBeenCalled()
      expect(requestedPaths()).toEqual(['/health'])
    })

    it('已保存账号:启动前换 token 写进 Agent 配置;口令只发给中继的登录接口,token 不进日志', async () => {
      secrets[ACCOUNT_USER_KEY] = 'teacher'
      secrets[ACCOUNT_PASSWORD_KEY] = 'correct horse battery'
      mocks.fetch.mockImplementation(
        relayFetch({ ...loginRequired, '/auth/login': tokenRoute }),
      )
      settings.general.remoteAccessEnabled = true
      await service.start()
      expect(service.getStatus()).toMatchObject({
        state: 'online',
        relayAuth: 'required',
        account: 'teacher',
        authIssue: null,
      })
      const login = mocks.fetch.mock.calls.find(
        ([input]) => new URL(String(input)).pathname === '/auth/login',
      )
      expect(new URL(String(login![0])).toString()).toBe('https://relay.example/auth/login')
      expect(JSON.parse(String((login![1] as RequestInit).body))).toEqual({
        username: 'teacher',
        password: 'correct horse battery',
      })
      // 307/308 会把带口令的请求体重放到别的主机:不跟随重定向,也不带 Cookie。
      expect(login![1]).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' })
      const config = JSON.parse(child.stdinWrites[0]) as Record<string, unknown>
      expect(config.accountToken).toBe(TOKEN)
      // Agent 崩溃时 stderr 会进日志:token 必须被抹掉
      child.stderr.write(`Authorization: Bearer ${TOKEN}\n`)
      child.emit('exit', 7, null)
      await flush()
      const logs = mocks.log.mock.calls.flat().join(' ')
      expect(logs).not.toContain(TOKEN)
      expect(logs).not.toContain('correct horse battery')
    })

    it('保存的密码已失效:报「账号或密码不正确」,不起 Agent', async () => {
      secrets[ACCOUNT_USER_KEY] = 'teacher'
      secrets[ACCOUNT_PASSWORD_KEY] = 'no-longer-valid'
      mocks.fetch.mockImplementation(relayFetch({ ...loginRequired, '/auth/login': 401 }))
      settings.general.remoteAccessEnabled = true
      await service.start()
      expect(service.getStatus()).toMatchObject({
        state: 'error',
        relayAuth: 'required',
        account: 'teacher',
        authIssue: 'invalid-credentials',
      })
      expect(service.getStatus().error).toContain('不正确')
      expect(mocks.spawn).not.toHaveBeenCalled()
    })

    it('登录尝试过多(429):提示稍后再试', async () => {
      secrets[ACCOUNT_USER_KEY] = 'teacher'
      secrets[ACCOUNT_PASSWORD_KEY] = 'correct horse battery'
      mocks.fetch.mockImplementation(relayFetch({ ...loginRequired, '/auth/login': 429 }))
      settings.general.remoteAccessEnabled = true
      await service.start()
      expect(service.getStatus()).toMatchObject({ state: 'error', authIssue: 'login-locked' })
      expect(mocks.spawn).not.toHaveBeenCalled()
    })

    it('login():先向中继验证再保存;在跑的 Agent 重启并带上新 token', async () => {
      settings.general.remoteAccessEnabled = true
      respawnOnEachSpawn()
      await service.start()
      expect(JSON.parse(child.stdinWrites[0] ?? '{}')).not.toHaveProperty('accountToken')

      // 中继这时开启了登录
      mocks.fetch.mockImplementation(relayFetch({ ...loginRequired, '/auth/login': tokenRoute }))
      await service.login(' teacher ', 'correct horse battery')
      expect(accountSecrets()).toEqual({
        [ACCOUNT_USER_KEY]: 'teacher',
        [ACCOUNT_PASSWORD_KEY]: 'correct horse battery',
      })
      expect(service.getStatus()).toMatchObject({
        state: 'online',
        relayAuth: 'required',
        account: 'teacher',
        authIssue: null,
      })
      expect(mocks.spawn).toHaveBeenCalledTimes(2)
      expect(JSON.parse(child.stdinWrites[0] ?? '{}').accountToken).toBe(TOKEN)
      const logs = mocks.log.mock.calls.flat().join(' ')
      expect(logs).not.toContain(TOKEN)
      expect(logs).not.toContain('correct horse battery')
    })

    it('密码不对:login() 拒绝、不写 keystore、在跑的 Agent 不动', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      mocks.fetch.mockImplementation(relayFetch({ ...loginRequired, '/auth/login': 401 }))
      await expect(service.login('teacher', 'wrong-password')).rejects.toThrow('不正确')
      expect(accountSecrets()).toEqual({})
      expect(service.getStatus()).toMatchObject({
        state: 'online',
        account: null,
        authIssue: 'invalid-credentials',
      })
      expect(mocks.spawn).toHaveBeenCalledTimes(1)
    })

    it('账号口令的格式要求与中继一致:用户名非空、口令至少 8 字节;不合规不发请求', async () => {
      await expect(service.login('teacher', 'short')).rejects.toThrow()
      await expect(service.login('  ', 'correct horse battery')).rejects.toThrow()
      expect(mocks.fetch).not.toHaveBeenCalled()
      expect(accountSecrets()).toEqual({})
    })

    it('logout():删掉保存的账号;中继要求登录时停在「需要登录」,不再起 Agent', async () => {
      secrets[ACCOUNT_USER_KEY] = 'teacher'
      secrets[ACCOUNT_PASSWORD_KEY] = 'correct horse battery'
      mocks.fetch.mockImplementation(relayFetch({ ...loginRequired, '/auth/login': tokenRoute }))
      settings.general.remoteAccessEnabled = true
      respawnOnEachSpawn()
      await service.start()
      expect(service.getStatus().state).toBe('online')

      await service.logout()
      expect(accountSecrets()).toEqual({})
      expect(service.getStatus()).toMatchObject({
        state: 'error',
        account: null,
        authIssue: 'login-required',
      })
      // 旧 Agent 已停;新 Agent 因为没登录而不起
      expect(mocks.spawn).toHaveBeenCalledTimes(1)
      expect(mocks.closeGateway).toHaveBeenCalledTimes(1)
    })

    it('Agent 被中继拒绝(auth 事件):丢掉 token、重登一次并重启;再被拒就停下报错,不循环', async () => {
      secrets[ACCOUNT_USER_KEY] = 'teacher'
      secrets[ACCOUNT_PASSWORD_KEY] = 'correct horse battery'
      mocks.fetch.mockImplementation(relayFetch({ ...loginRequired, '/auth/login': tokenRoute }))
      settings.general.remoteAccessEnabled = true
      respawnOnEachSpawn()
      await service.start()
      // 同一个 Agent 进程会按退避反复上报,只处理第一次
      const first = child
      first.emitStdout({ type: 'auth', message: 'account login required' })
      first.emitStdout({ type: 'auth', message: 'account login required' })
      await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(2))
      expect(requestedPaths().filter((path) => path === '/auth/login')).toHaveLength(2)
      expect(service.getStatus()).toMatchObject({ state: 'online', account: 'teacher' })

      // 新 Agent 还是被拒:不再重启,停在错误状态等老师处理
      child.emitStdout({ type: 'auth', message: 'account login required' })
      await vi.waitFor(() => expect(service.getStatus().state).toBe('error'))
      expect(mocks.spawn).toHaveBeenCalledTimes(2)
      expect(service.getStatus()).toMatchObject({ account: 'teacher', authIssue: 'invalid-credentials' })
      // 与崩溃同一口径:同配置的 sync 不自动复活
      await service.syncFromSettings()
      expect(mocks.spawn).toHaveBeenCalledTimes(2)
    })

    it('reset() 连中继账号与 token 一起清掉', async () => {
      secrets[ACCOUNT_USER_KEY] = 'teacher'
      secrets[ACCOUNT_PASSWORD_KEY] = 'correct horse battery'
      mocks.fetch.mockImplementation(relayFetch({ ...loginRequired, '/auth/login': tokenRoute }))
      settings.general.remoteAccessEnabled = true
      child.exitOnRevoke = true
      await service.start()
      await service.reset()
      expect(accountSecrets()).toEqual({})
      expect(service.getStatus()).toMatchObject({ account: null, authIssue: null })
    })
  })

  describe('实验申请链接', () => {
    it('createApply():发 apply.create,收到同请求号、本机设备的 apply 事件才返回载荷', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      const pending = service.createApply()
      await flush()
      const command = JSON.parse(child.stdinWrites.at(-1) ?? '{}') as { type: string; requestId: string }
      expect(command.type).toBe('apply.create')
      const payload = {
        v: 1,
        relay: 'https://relay.example',
        deviceId: service.getStatus().deviceId,
        code: 'apply-one-time',
        exp: 1893456000,
      }
      // 别的请求号、别的设备的应答都不认
      child.emitStdout({ type: 'apply', requestId: 'not-mine', apply: payload })
      child.emitStdout({
        type: 'apply',
        requestId: command.requestId,
        apply: { ...payload, deviceId: 'another-device' },
      })
      await flush()
      child.emitStdout({ type: 'apply', requestId: command.requestId, apply: payload })
      await expect(pending).resolves.toEqual(payload)
    })

    it('没在跑时 createApply() 直接拒绝;停止时在途请求被拒绝', async () => {
      await expect(service.createApply()).rejects.toThrow('not running')
      settings.general.remoteAccessEnabled = true
      child.exitOnRevoke = true
      await service.start()
      const pending = service.createApply()
      const rejected = expect(pending).rejects.toThrow('stopped')
      await flush()
      await service.stop()
      await rejected
    })
  })

  describe('访问钥匙', () => {
    const noKeyStatus = { present: false, relaySupported: null, createdAt: null, lastUsedAt: null }

    /** 一把合法的钥匙(与 createRemoteAccessKey 同样的形状)。 */
    function newKey(): StoredRemoteAccessKey {
      const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      return {
        code: randomBytes(32).toString('base64url'),
        hostPrivateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
        createdAt: 1_700_000_000_000,
      }
    }

    function keyPayload(deviceId: string | null): RemoteAccessKeyPayload {
      return {
        v: 1,
        relay: 'https://relay.example',
        deviceId: deviceId ?? 'device',
        pub: 'public',
        eph: 'key-host',
        sig: 'signature',
        code: 'key-code',
        kind: 'key',
      }
    }

    function lastCommand(): Record<string, unknown> {
      return JSON.parse(child.stdinWrites.at(-1) ?? '{}') as Record<string, unknown>
    }

    it('没生成过钥匙:状态如实报告,没有中继能力位的旧中继记为「不支持」', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      expect(service.getStatus().accessKey).toEqual({ ...noKeyStatus, relaySupported: false })
      expect(service.getStatus().controllerViaKey).toBe(false)
      expect(JSON.parse(child.stdinWrites[0] ?? '{}')).not.toHaveProperty('accessKey')
      expect(await service.keyShow()).toBeNull()
    })

    it('中继的 /health 带 accessKey 能力位:状态里 relaySupported=true', async () => {
      settings.general.remoteAccessEnabled = true
      mocks.fetch.mockImplementation(
        relayFetch({ '/health': { status: 'ok', auth: 'off', accessKey: true } }),
      )
      await service.start()
      expect(service.getStatus().accessKey.relaySupported).toBe(true)
    })

    it('keyCreate():生成并存入 keystore,发 key.set,等 Agent 回载荷(二维码内容)才返回', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      const deviceId = service.getStatus().deviceId
      const creating = service.keyCreate()
      await flush()
      const command = lastCommand() as { type: string; requestId: string; accessKey: StoredRemoteAccessKey }
      expect(command.type).toBe('key.set')
      // 存进 keystore 的就是发给 Agent 的那一把;Agent 的 createdAt 是 Unix 秒
      const stored = JSON.parse(secrets[ACCESS_KEY] ?? 'null') as StoredRemoteAccessKey | null
      expect(stored).toMatchObject({ code: command.accessKey.code, hostPrivateKey: command.accessKey.hostPrivateKey })
      expect(Buffer.from(String(stored?.code), 'base64url')).toHaveLength(32)
      expect(command.accessKey.createdAt).toBe(Math.floor(Number(stored?.createdAt) / 1000))
      expect(() => createPrivateKey({ key: Buffer.from(String(stored?.hostPrivateKey), 'base64url'), format: 'der', type: 'pkcs8' })).not.toThrow()

      // 别的设备、残缺的载荷都不认:这会儿生成还没返回,二维码也还拿不到
      child.emitStdout({ type: 'key', requestId: command.requestId, key: keyPayload('another-device') })
      child.emitStdout({ type: 'key', requestId: command.requestId, key: { v: 1 } })
      await flush()
      let returned = false
      void creating.then(
        () => {
          returned = true
        },
        () => {},
      )
      await flush()
      expect(returned).toBe(false)
      await expect(service.keyShow()).resolves.toBeNull()
      child.emitStdout({ type: 'key', requestId: command.requestId, key: keyPayload(deviceId) })
      await creating
      expect(await service.keyShow()).toEqual(keyPayload(deviceId))
      expect(service.getStatus().accessKey).toMatchObject({
        present: true,
        createdAt: Number(stored?.createdAt),
        lastUsedAt: null,
      })
      // 已有钥匙时再点生成:不换钥匙、不再发指令
      const writes = child.stdinWrites.length
      await service.keyCreate()
      expect(child.stdinWrites).toHaveLength(writes)
      expect(secrets[ACCESS_KEY]).toBe(JSON.stringify(stored))
    })

    it('已生成的钥匙随 Agent 启动配置带过去;Agent 启动时回的 key 事件让二维码可显示', async () => {
      const key = newKey()
      secrets[ACCESS_KEY] = JSON.stringify(key)
      settings.general.remoteAccessEnabled = true
      await service.init()
      await service.start()
      expect(JSON.parse(child.stdinWrites[0] ?? '{}').accessKey).toEqual({
        code: key.code,
        hostPrivateKey: key.hostPrivateKey,
        createdAt: Math.floor(key.createdAt / 1000),
      })
      expect(service.getStatus().accessKey).toMatchObject({ present: true, createdAt: key.createdAt, lastUsedAt: null })
      expect(await service.keyShow()).toBeNull()
      child.emitStdout({ type: 'key', key: keyPayload(service.getStatus().deviceId) })
      expect(await service.keyShow()).toEqual(keyPayload(service.getStatus().deviceId))
    })

    it('状态里的「上次使用 / 凭钥匙连接」跟着 Agent 的快照走(Go 的 omitempty:字段不在就是没有)', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      child.emitStdout({
        type: 'status',
        status: {
          state: 'controlled',
          controllerEpoch: 7,
          connectionMode: 'relay',
          accessKey: { createdAt: 1_700_000_000, lastUsedAt: 1_700_000_600 },
          controllerViaKey: true,
        },
      })
      expect(service.getStatus()).toMatchObject({
        controllerViaKey: true,
        accessKey: { lastUsedAt: 1_700_000_600_000 },
      })
      child.emitStdout({ type: 'status', status: { state: 'online', connectionMode: 'relay', accessKey: { createdAt: 1_700_000_000 } } })
      expect(service.getStatus()).toMatchObject({ controllerViaKey: false, accessKey: { lastUsedAt: null } })
    })

    it('keyRevoke():从 keystore 删掉、发 key.revoke、二维码内容随即不可再取', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      const creating = service.keyCreate()
      await flush()
      child.emitStdout({ type: 'key', key: keyPayload(service.getStatus().deviceId) })
      await creating
      await service.keyRevoke()
      expect(lastCommand().type).toBe('key.revoke')
      expect(secrets[ACCESS_KEY]).toBeUndefined()
      expect(await service.keyShow()).toBeNull()
      expect(service.getStatus().accessKey).toMatchObject({ present: false, createdAt: null })
      // 作废之后 Agent 仍带着旧状态事件回显「凭钥匙连接」时,以 Agent 为准
      child.emitStdout({ type: 'status', status: { state: 'online', connectionMode: 'relay' } })
      expect(service.getStatus().controllerViaKey).toBe(false)
    })

    it('没在跑时也能生成与作废(下次启动 Agent 时随配置带过去 / 同步作废)', async () => {
      await service.keyCreate()
      expect(secrets[ACCESS_KEY]).toBeDefined()
      expect(mocks.spawn).not.toHaveBeenCalled()
      settings.general.remoteAccessEnabled = true
      await service.start()
      expect(JSON.parse(child.stdinWrites[0] ?? '{}').accessKey).toMatchObject({ code: JSON.parse(secrets[ACCESS_KEY]).code })
      await service.keyRevoke()
      expect(secrets[ACCESS_KEY]).toBeUndefined()
    })

    it('reset() 把钥匙一起清掉', async () => {
      await service.keyCreate()
      settings.general.remoteAccessEnabled = true
      child.exitOnRevoke = true
      await service.start()
      await service.reset()
      expect(secrets[ACCESS_KEY]).toBeUndefined()
      expect(service.getStatus().accessKey.present).toBe(false)
    })

    it('钥匙的码与主机私钥不进日志(Agent 崩溃时 stderr 原样进日志,必须被抹掉)', async () => {
      settings.general.remoteAccessEnabled = true
      await service.start()
      const creating = service.keyCreate()
      await flush()
      const command = lastCommand() as { accessKey: StoredRemoteAccessKey }
      child.emitStdout({ type: 'key', key: keyPayload(service.getStatus().deviceId) })
      await creating
      // 写成通用脱敏规则认不出的样子(没有「code=」字样):钥匙码只能靠它在名单里被抹掉
      child.stderr.write(`agent failed after ${command.accessKey.code} / ${command.accessKey.hostPrivateKey}\n`)
      child.emit('exit', 7, null)
      await flush()
      const logs = mocks.log.mock.calls.flat().join(' ')
      expect(logs).not.toContain(command.accessKey.code)
      expect(logs).not.toContain(command.accessKey.hostPrivateKey)
    })
  })
})
