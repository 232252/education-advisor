// =============================================================
// webUiService — 编排层测试(子模块 schedule/security/gateway/tls
// 各有专测,这里测它们与状态机的协同):
//   syncFromSettings 开关/重启去重(startKey)、端口 EADDRINUSE 扫描、
//   HTTPS 自定义证书不可读回退、regenerateToken 强制重启、
//   openInBrowser 未监听拒绝 / 如实转告「没打开」、恢复默认设置后旧令牌作废、
//   init 的遗留密钥清理与 tick 驱动、
//   keystore 加载落定之前不铸令牌 / 不起网关(托盘初始化早于 init 的时机)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import path from 'node:path'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(() => path.join(fileTmpDir(), 'webui-svc-test')),
  getSettings: vi.fn(),
  getSecret: vi.fn(() => ''),
  setSecret: vi.fn(),
  deleteSecret: vi.fn(),
  /** batch250:keystore 的异步加载——用例可以让它悬着,模拟磁盘慢(加载还没落定) */
  keystoreReady: vi.fn(async () => {}),
  keystoreLoaded: vi.fn(() => true),
  startWebUiGateway: vi.fn(),
  openExternalUrl: vi.fn(),
  openAppUrl: vi.fn(async () => true),
  loadTlsFromFiles: vi.fn(() => null),
  ensureWebUiTls: vi.fn(async () => ({
    material: { cert: 'c', key: 'k' },
    fingerprintSha256: 'fp-256',
  })),
  listListenUrls: vi.fn(() => ['https://127.0.0.1:18765/?t=abc']),
  listDirectAccess: vi.fn(() => ({ loopback: [], lanIpv4: ['192.168.1.5'], lanIpv6: [] })),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))

vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: {
    ready: mocks.keystoreReady,
    get loaded() {
      return mocks.keystoreLoaded()
    },
    getSecret: mocks.getSecret,
    setSecret: mocks.setSecret,
    deleteSecret: mocks.deleteSecret,
  },
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))

vi.mock('../../src/main/services/webui/gateway', () => ({
  startWebUiGateway: mocks.startWebUiGateway,
}))

vi.mock('../../src/main/services/webui/tls', () => ({
  ensureWebUiTls: mocks.ensureWebUiTls,
  loadTlsFromFiles: mocks.loadTlsFromFiles,
  listListenUrls: mocks.listListenUrls,
  listDirectAccess: mocks.listDirectAccess,
}))

vi.mock('../../src/main/utils/open-external', () => ({
  openExternalUrl: mocks.openExternalUrl,
  openAppUrl: mocks.openAppUrl,
}))

import { LEGACY_CF_TUNNEL_SECRET_KEY } from '../../src/main/services/webui/security'
import { webUiService } from '../../src/main/services/webui-service'

/** 基准设置: 默认 http/loopback/lan 语义见 asBind 缺省 */
function settings(overrides: Record<string, unknown> = {}) {
  return {
    general: {
      webUiMode: 'off',
      webUiPort: 18765,
      webUiProtocol: 'http',
      webUiBind: 'lan',
      webUiIpv6: true,
      webUiTlsCertPath: '',
      webUiTlsKeyPath: '',
      timezone: 'UTC',
      ...overrides,
    },
  }
}

function gatewayHandle(port: number) {
  return { port, close: vi.fn(async () => {}) }
}

describe('webUiService 编排层', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getSettings.mockReturnValue(settings())
    // clearAllMocks 不还原实现:显式回到「keystore 已加载、里面没有令牌」的起点
    mocks.getSecret.mockReturnValue('')
    mocks.keystoreReady.mockImplementation(async () => {})
    mocks.keystoreLoaded.mockImplementation(() => true)
    mocks.startWebUiGateway.mockImplementation(async (o: { port: number }) => gatewayHandle(o.port))
  })

  afterEach(async () => {
    await webUiService.shutdown()
  })

  it('mode=off: 不启动网关;getStatus 报未监听', async () => {
    await webUiService.syncFromSettings()
    expect(mocks.startWebUiGateway).not.toHaveBeenCalled()
    const st = webUiService.getStatus()
    expect(st.listening).toBe(false)
    expect(st.urls).toEqual([])
  })

  it('mode=always: 启动网关;相同设置重复 sync 不重启(startKey 去重)', async () => {
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    await webUiService.syncFromSettings()
    expect(mocks.startWebUiGateway).toHaveBeenCalledTimes(1)
    expect(webUiService.getStatus().listening).toBe(true)

    await webUiService.syncFromSettings()
    await webUiService.syncFromSettings()
    expect(mocks.startWebUiGateway).toHaveBeenCalledTimes(1)
  })

  // batch249:暂存目录 webui-uploads 会按修改时间清理;网页版里选的证书/私钥路径存在设置里、
  // 指向暂存目录 —— 网关必须拿到保留名单,否则过几天证书被清掉、HTTPS 悄悄退回自签证书。
  it('启动网关时把设置里的证书/私钥路径交给网关保留;空白项不进名单', async () => {
    mocks.getSettings.mockReturnValue(
      settings({
        webUiMode: 'always',
        webUiTlsCertPath: 'C:\\data\\webui-uploads\\1700000000000-ab12cd34-cert.pem',
        webUiTlsKeyPath: '  ',
      }),
    )
    await webUiService.syncFromSettings()
    const opts = mocks.startWebUiGateway.mock.calls[0]?.[0] as { protectedUploads?: string[] }
    expect(opts.protectedUploads).toEqual(['C:\\data\\webui-uploads\\1700000000000-ab12cd34-cert.pem'])

    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    vi.clearAllMocks()
    await webUiService.syncFromSettings()
    const bare = mocks.startWebUiGateway.mock.calls[0]?.[0] as { protectedUploads?: string[] }
    expect(bare.protectedUploads).toEqual([])
  })

  it('设置变化(port)触发重启: 旧网关 close,新网关建立', async () => {
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always', webUiPort: 18800 }))
    await webUiService.syncFromSettings()
    expect(webUiService.getStatus().port).toBe(18800)

    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always', webUiPort: 18900 }))
    await webUiService.syncFromSettings()
    expect(mocks.startWebUiGateway).toHaveBeenCalledTimes(2)
    expect(webUiService.getStatus().port).toBe(18900)
  })

  it('EADDRINUSE 逐 +1 扫描端口,最多 12 次', async () => {
    let n = 0
    mocks.startWebUiGateway.mockImplementation(async (o: { port: number }) => {
      n++
      if (n <= 2) {
        const e = new Error('in use') as NodeJS.ErrnoException
        e.code = 'EADDRINUSE'
        throw e
      }
      return gatewayHandle(o.port)
    })
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always', webUiPort: 18765 }))
    await webUiService.syncFromSettings()
    expect(n).toBe(3)
    expect(webUiService.getStatus().port).toBe(18767)
    expect(webUiService.getStatus().error).toBeNull()
  })

  // 防呆: 首选端口接近 65535 时,+offset 溢出不得回到已占用的首选端口
  // (原实现 12 次重试全撞同一口,WebUI 永不启动),应回绕到低端口段。
  it('首选端口=65535 被占: 回绕低端口而非死撞同口', async () => {
    const tried: number[] = []
    mocks.startWebUiGateway.mockImplementation(async (o: { port: number }) => {
      tried.push(o.port)
      if (o.port === 65535) {
        const e = new Error('in use') as NodeJS.ErrnoException
        e.code = 'EADDRINUSE'
        throw e
      }
      return gatewayHandle(o.port)
    })
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always', webUiPort: 65535 }))
    await webUiService.syncFromSettings()
    expect(webUiService.getStatus().listening).toBe(true)
    // 第二次尝试必须是不同端口(回绕),不得重复 65535
    expect(tried.length).toBeGreaterThanOrEqual(2)
    expect(tried[1]).not.toBe(65535)
    expect(new Set(tried).size).toBe(tried.length)
  })

  it('非 EADDRINUSE 失败不重试,lastError 呈现', async () => {
    mocks.startWebUiGateway.mockImplementation(async () => {
      const e = new Error('bad token') as NodeJS.ErrnoException
      e.code = 'EINVAL'
      throw e
    })
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    await webUiService.syncFromSettings()
    expect(mocks.startWebUiGateway).toHaveBeenCalledTimes(1)
    const st = webUiService.getStatus()
    expect(st.listening).toBe(false)
    expect(st.error).toContain('bad token')
  })

  it('https: 自定义证书路径给了但读不出 → 回退自签并提示', async () => {
    mocks.getSettings.mockReturnValue(
      settings({
        webUiMode: 'always',
        webUiProtocol: 'https',
        webUiTlsCertPath: 'C:/certs/x.pem',
        webUiTlsKeyPath: 'C:/certs/x.key',
      }),
    )
    await webUiService.syncFromSettings()
    const st = webUiService.getStatus()
    expect(st.listening).toBe(true)
    expect(st.usingCustomCert).toBe(false)
    expect(st.fingerprintSha256).toBe('fp-256')
    expect(st.error).toContain('回退为自签证书')
  })

  it('regenerateToken: 生成新令牌并强制网关重启', async () => {
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    await webUiService.syncFromSettings()
    const before = webUiService.getStatus().accessToken
    const r = await webUiService.regenerateToken()
    expect(r.success).toBe(true)
    const after = webUiService.getStatus().accessToken
    expect(after).not.toBe(before)
    expect(mocks.startWebUiGateway).toHaveBeenCalledTimes(2)
  })

  it('batch62: 在途启动期间换令牌 — 网关最终必须认新令牌(不静默失配)', async () => {
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    // 第一次启动挂起(模拟 TLS/绑定 await 窗口),后续立即完成
    let releaseFirst: (() => void) | null = null
    const tokens: string[] = []
    mocks.startWebUiGateway.mockImplementation(async (o: { port: number; token: string }) => {
      tokens.push(o.token)
      if (tokens.length === 1) {
        await new Promise<void>((r) => {
          releaseFirst = r
        })
      }
      return gatewayHandle(o.port)
    })
    const firstSync = webUiService.syncFromSettings()
    // 等第一次启动真正进入 await(宏任务轮询)
    const t0 = Date.now()
    while (releaseFirst === null && Date.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(releaseFirst).not.toBeNull()
    const oldToken = webUiService.getStatus().accessToken

    // 精确微任务时序: 释放旧启动(续体排队,将记 lastStartKey=旧key),
    // 同一同步段内立即换令牌 — regen 的 sync 见 handle 仍 null(续体未跑)
    // 且 starting=true → start 早退,其续体排在旧启动续体**之后**,
    // 把 lastStartKey 覆写成新 key。结果: 网关认旧令牌,键却记新值,
    // 后续所有 tick "key 相同"永不重启 → 复制的新链接 401。
    releaseFirst?.()
    const regen = webUiService.regenerateToken()
    await firstSync
    await regen
    const newToken = webUiService.getStatus().accessToken
    expect(newToken).not.toBe(oldToken)

    // 再给若干轮 tick 机会 — 失配必须触发重启,不得静默沿用旧令牌网关
    await webUiService.syncFromSettings()
    await new Promise((r) => setTimeout(r, 20))

    const lastGatewayToken = tokens[tokens.length - 1]
    expect(lastGatewayToken).toBe(newToken)
    expect(webUiService.getStatus().listening).toBe(true)
  })

  it('openInBrowser: 未监听返回结构化失败;监听时打开 127.0.0.1 地址', async () => {
    const r0 = await webUiService.openInBrowser()
    expect(r0.success).toBe(false)
    expect(r0.error).toContain('未在监听')

    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    await webUiService.syncFromSettings()
    const r1 = await webUiService.openInBrowser()
    expect(r1.success).toBe(true)
    expect(r1.url).toBe('https://127.0.0.1:18765/?t=abc')
    expect(mocks.openAppUrl).toHaveBeenCalledWith('https://127.0.0.1:18765/?t=abc')
    // 渲染层外链那份白名单(https / mailto)不该拿来开应用自己的地址——
    // batch247 之前走的是它:选了 HTTP 协议时点了「在浏览器打开」没反应,却报成功
    expect(mocks.openExternalUrl).not.toHaveBeenCalled()
  })

  it('batch247 openInBrowser: 系统浏览器没打开 → 如实返回失败并带上地址,不报成功', async () => {
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    await webUiService.syncFromSettings()
    mocks.openAppUrl.mockResolvedValueOnce(false)
    const r = await webUiService.openInBrowser()
    expect(r.success).toBe(false)
    expect(r.url).toBe('https://127.0.0.1:18765/?t=abc')
    expect(r.error).toContain('复制')
  })

  it('batch247 恢复默认设置后旧令牌作废: keystore 里的没了,内存里那份也要丢,下一次 sync 换新令牌重启网关', async () => {
    const stored = 'STORED-TOKEN_0123456789abcdefghijklmnopqrs'
    mocks.getSecret.mockReturnValue(stored)
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    // 单例跨用例:先丢掉前面的用例留下的内存令牌,从 keystore 那份起步
    webUiService.forgetAccessToken()
    await webUiService.syncFromSettings()
    expect(webUiService.getStatus().accessToken).toBe(stored)

    // 「恢复默认设置」做了什么:keystore 里删掉令牌,再通知 WebUI 重新同步。
    // 此前内存里的旧令牌没人清:本次会话里旧令牌一直有效、界面也还显示它,重启后才换
    mocks.getSecret.mockReturnValue('')
    mocks.setSecret.mockClear()
    mocks.startWebUiGateway.mockClear()
    webUiService.forgetAccessToken()
    await webUiService.syncFromSettings()

    const fresh = webUiService.getStatus().accessToken
    expect(fresh).not.toBe(stored)
    expect(fresh.length).toBeGreaterThanOrEqual(32)
    expect(mocks.setSecret).toHaveBeenCalledWith('webui-access-token', fresh)
    expect(mocks.startWebUiGateway).toHaveBeenCalledTimes(1)
  })

  it('init: 清理遗留 CF tunnel 密钥并按 tick 周期再同步', async () => {
    vi.useFakeTimers()
    try {
      mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
      await webUiService.init()
      expect(mocks.deleteSecret).toHaveBeenCalledWith(LEGACY_CF_TUNNEL_SECRET_KEY)
      const callsAfterInit = mocks.startWebUiGateway.mock.calls.length
      expect(callsAfterInit).toBe(1)

      await vi.advanceTimersByTimeAsync(15_000)
      await vi.advanceTimersByTimeAsync(15_000)
      // 两次 tick,设置未变 → startKey 去重,不重启
      expect(mocks.startWebUiGateway.mock.calls.length).toBe(1)
    } finally {
      await webUiService.shutdown()
      vi.useRealTimers()
    }
  })

  // batch250:keystore 是异步加载的,加载落定前 getSecret 读到的是空缓存——「读不到」不等于「没有」。
  // 启动时 initTray 先于 webUiService.init() 调 getStatus();磁盘慢一点(杀毒扫描、漫游目录)时
  // ensureToken() 会据此铸一枚新令牌写回去,磁盘上的旧令牌被盖掉,教师手机上存的链接全部失效。
  // 让 keystore 的加载悬着,复现这个时机。
  function pendingKeystoreLoad() {
    const OLD = 'OLD-TOKEN_0123456789abcdefghijklmnopqrs'
    let settled = false
    let release!: () => void
    // 与真实 keystore 同形:ready() 每次给的是同一个 promise,落定之后一直返回它
    const pending = new Promise<void>((resolve) => {
      release = () => {
        settled = true
        resolve()
      }
    })
    mocks.keystoreLoaded.mockImplementation(() => settled)
    mocks.keystoreReady.mockImplementation(() => pending)
    mocks.getSecret.mockImplementation(() => (settled ? OLD : ''))
    return { OLD, finish: () => release() }
  }

  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

  it('batch250 keystore 还没加载完时取状态(托盘初始化就是这个时机):不铸新令牌;加载完后沿用磁盘上的旧令牌', async () => {
    const { OLD, finish } = pendingKeystoreLoad()
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'off' }))
    webUiService.forgetAccessToken()

    const st = webUiService.getStatus()
    // 改前:读到空就铸新令牌写回去(setSecret 在这一步就被调了),磁盘上的旧令牌从此读不回来
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(st.accessToken).toBe('')
    expect(st.listening).toBe(false)

    finish()
    await settle()
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(webUiService.getStatus().accessToken).toBe(OLD)
  })

  it('batch250 keystore 加载完之前 sync 不启动网关;加载完才用磁盘上的令牌启动,不另铸', async () => {
    const { OLD, finish } = pendingKeystoreLoad()
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    webUiService.forgetAccessToken()

    const syncing = webUiService.syncFromSettings()
    await settle()
    expect(mocks.startWebUiGateway).not.toHaveBeenCalled()
    expect(mocks.setSecret).not.toHaveBeenCalled()

    finish()
    await syncing
    expect(mocks.startWebUiGateway).toHaveBeenCalledTimes(1)
    expect(mocks.startWebUiGateway.mock.calls[0]?.[0]).toMatchObject({ token: OLD })
    expect(mocks.setSecret).not.toHaveBeenCalled()
  })

  it('batch250 加载落定后仍拿不到可用令牌:绝不用空令牌起网关,如实报错', async () => {
    mocks.keystoreLoaded.mockImplementation(() => false)
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    webUiService.forgetAccessToken()

    await webUiService.syncFromSettings()
    expect(mocks.startWebUiGateway).not.toHaveBeenCalled()
    const st = webUiService.getStatus()
    expect(st.listening).toBe(false)
    expect(st.accessToken).toBe('')
    expect(st.error).toContain('令牌')
  })

  it('batch250 刷新令牌也等 keystore 加载完:加载完之前不落库', async () => {
    const { finish } = pendingKeystoreLoad()
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'off' }))
    webUiService.forgetAccessToken()

    const regen = webUiService.regenerateToken()
    await settle()
    expect(mocks.setSecret).not.toHaveBeenCalled()
    finish()
    await expect(regen).resolves.toEqual({ success: true })
    expect(mocks.setSecret).toHaveBeenCalledTimes(1)
  })

  it('batch250 渲染层取状态走 getStatusWhenReady:等 keystore 加载完再给', async () => {
    const { OLD, finish } = pendingKeystoreLoad()
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'off' }))
    webUiService.forgetAccessToken()

    let resolved: unknown = null
    const pending = webUiService.getStatusWhenReady().then((s) => {
      resolved = s
      return s
    })
    await settle()
    expect(resolved).toBeNull()
    finish()
    await pending
    expect((resolved as { accessToken: string }).accessToken).toBe(OLD)
  })

  it('batch250 落定后仍拿不到令牌时,等待只挂一个(不沿微任务一路重挂把事件循环饿死)', async () => {
    mocks.keystoreLoaded.mockImplementation(() => false)
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'always' }))
    webUiService.forgetAccessToken()

    await webUiService.syncFromSettings()
    await settle()
    const calls = mocks.keystoreReady.mock.calls.length
    expect(calls).toBeLessThanOrEqual(2)
    // 再给事件循环几圈:次数不该继续涨(第一版每次回调里都重新挂一个 ready().then)
    for (let i = 0; i < 20; i++) await settle()
    expect(mocks.keystoreReady.mock.calls.length).toBe(calls)
  })
})
