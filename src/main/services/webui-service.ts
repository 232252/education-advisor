// =============================================================
// WebUI 服务 — HTTP/HTTPS，绑定范围 loopback / lan / all
// 模式: off 关闭 / always 长开 / scheduled 定时开
// 访问令牌持久化到 keystore（256-bit，不自动轮换）
// =============================================================

import path from 'node:path'
import type { WebUiBind, WebUiMode, WebUiProtocol, WebUiStatus } from '@shared/types'
import { app } from 'electron'
import { errText } from '../utils/err-text'
import { log } from '../utils/logger'
import { openAppUrl } from '../utils/open-external'
import { keystoreService } from './keystore-service'
import { resolveAppDataDir } from './paths'
import { settingsService } from './settings-service'
import { type GatewayHandle, startWebUiGateway } from './webui/gateway'
import { shouldWebUiListen } from './webui/schedule'
import {
  generateAccessToken,
  isUsableAccessToken,
  LEGACY_CF_TUNNEL_SECRET_KEY,
  listenHost,
  tokenBits,
  WEBUI_ACCESS_TOKEN_KEY,
  WEBUI_OWNER_TOKEN_KEY,
} from './webui/security'
import {
  ensureWebUiTls,
  listDirectAccess,
  listListenUrls,
  loadTlsFromFiles,
  type TlsMaterial,
} from './webui/tls'

const DEFAULT_PORT = 18765
const TICK_MS = 15_000

function clampPort(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(n) || n < 1024 || n > 65535) return DEFAULT_PORT
  return n
}

function asProtocol(value: unknown): WebUiProtocol {
  return value === 'http' ? 'http' : 'https'
}

function asBind(value: unknown): WebUiBind {
  if (value === 'loopback' || value === 'all') return value
  return 'lan'
}

class WebUiService {
  private handle: GatewayHandle | null = null
  private token = ''
  private ownerToken = ''
  private fingerprint: string | null = null
  private usingCustomCert = false
  private lastError: string | null = null
  private tick: ReturnType<typeof setInterval> | null = null
  /**
   * batch181: 网关启动在途的 promise(替代原 `starting` 布尔)。
   * 用 promise 是为了让 stop 能"等启动落定再关" —— 原来 stop 只看 handle,
   * 启动窗口里执行关闭(教师改回 off / 定时时段结束 / 重新生成令牌)会先返回
   * "没在监听",随后 start 完成把 handle 赋上:网关留在监听,而界面显示已关闭
   * (绑定 lan/all 时等于教师以为关了、实际端口仍暴露)。
   */
  private startPromise: Promise<void> | null = null
  /**
   * batch181: 在途启动所用的配置键(令牌/端口/协议/绑定)。
   * sync 等在途启动后必须比对它:若在途那一次是用旧令牌起的,直接复用等于
   * "换了令牌却仍在用旧令牌网关"(batch62 的静默 401)。命中不一致时先 stop
   * (会等在途落定并关掉旧网关)再按新键重启。
   */
  private startingKey: string | null = null
  private lastStartKey: string | null = null
  private onStatus: (() => void) | null = null

  setStatusListener(fn: (() => void) | null): void {
    this.onStatus = fn
  }

  private notify(): void {
    this.onStatus?.()
  }

  private scheduleInput() {
    const s = settingsService.getSettings()
    return {
      mode: (s.general.webUiMode ?? 'off') as WebUiMode,
      timezone: s.general.timezone || 'UTC',
      start: s.general.webUiScheduleStart || '08:00',
      end: s.general.webUiScheduleEnd || '22:00',
      days: Array.isArray(s.general.webUiScheduleDays)
        ? s.general.webUiScheduleDays
        : [1, 2, 3, 4, 5],
    }
  }

  private ensureToken(): string {
    if (isUsableAccessToken(this.token)) return this.token
    const stored = keystoreService.getSecret(WEBUI_ACCESS_TOKEN_KEY) || ''
    if (isUsableAccessToken(stored)) {
      this.token = stored
      return this.token
    }
    // batch250:keystore 还没加载完——「读不到」不等于「没有」。这时铸新令牌写回去,会把磁盘上的
    // 旧令牌盖掉(教师手机上存的链接全部失效)。启动时 initTray 先于 init() 调 getStatus(),
    // 磁盘慢一点(杀毒扫描、漫游目录)就会撞上。等它加载完再定,这里先给空。
    if (!keystoreService.loaded) {
      void this.awaitKeystore()
      return ''
    }
    this.token = generateAccessToken()
    keystoreService.setSecret(WEBUI_ACCESS_TOKEN_KEY, this.token)
    return this.token
  }

  private ensureOwnerToken(): string {
    if (isUsableAccessToken(this.ownerToken)) return this.ownerToken
    const stored = keystoreService.getSecret(WEBUI_OWNER_TOKEN_KEY) || ''
    if (isUsableAccessToken(stored)) {
      this.ownerToken = stored
      return this.ownerToken
    }
    if (!keystoreService.loaded) {
      void this.awaitKeystore()
      return ''
    }
    this.ownerToken = generateAccessToken()
    keystoreService.setSecret(WEBUI_OWNER_TOKEN_KEY, this.ownerToken)
    return this.ownerToken
  }

  /** keystore 加载在途的等待(同一时刻只挂一个) */
  private keystoreWait: Promise<void> | null = null

  /**
   * batch250:等 keystore 加载落定,补定令牌并通知界面刷新。
   * 在途的等待只挂一个:加载落定后若仍拿不到令牌,ensureToken 再调到这里时复用这一个,
   * 不会沿微任务一路重挂下去(那会把事件循环饿死)。下一次 sync 会再试。
   */
  private awaitKeystore(): Promise<void> {
    if (this.keystoreWait) return this.keystoreWait
    const run = keystoreService
      .ready()
      .then(() => {
        this.ensureToken()
        this.notify()
      })
      .catch(() => {
        /* ready 不会拒绝(load 内部已兜底);兜一层,防未处理的拒绝 */
      })
    // 清掉 keystoreWait 排在回调之后:回调里的 ensureToken 再调到这里时复用这一个,不另起一条
    const wait = run.finally(() => {
      this.keystoreWait = null
    })
    this.keystoreWait = wait
    return wait
  }

  private startKey(): string {
    const s = settingsService.getSettings()
    return [
      s.general.webUiMode ?? 'off',
      clampPort(s.general.webUiPort),
      asProtocol(s.general.webUiProtocol),
      asBind(s.general.webUiBind),
      s.general.webUiIpv6 === false ? '0' : '1',
      s.general.webUiTlsCertPath || '',
      s.general.webUiTlsKeyPath || '',
      this.token,
      this.ownerToken,
    ].join('|')
  }

  /**
   * 同步取状态(托盘建菜单要同步拿)。keystore 还没加载完时 accessToken 是空串——
   * 不会为此铸新令牌(见 ensureToken);渲染层请走 getStatusWhenReady。
   */
  getStatus(): WebUiStatus {
    const input = this.scheduleInput()
    const s = settingsService.getSettings()
    const protocol = asProtocol(s.general.webUiProtocol)
    const bind = asBind(s.general.webUiBind)
    const ipv6 = s.general.webUiIpv6 !== false
    const token = this.ensureToken()
    const ownerToken = this.ensureOwnerToken()
    const port = this.handle?.port ?? clampPort(s.general.webUiPort)
    const listening = this.handle !== null
    const urlOpts = { protocol, ipv6, includeLan: bind !== 'loopback' }
    const urls = listening ? listListenUrls(port, token, urlOpts) : []
    const ownerUrls =
      listening && ownerToken
        ? listListenUrls(port, ownerToken, { protocol, ipv6: false, includeLan: false })
        : []
    const direct = listening
      ? listDirectAccess(port, token, urlOpts)
      : { loopback: [], lanIpv4: [], lanIpv6: [] }
    return {
      mode: input.mode,
      listening,
      protocol,
      bind,
      listenHost: listenHost(bind, ipv6),
      ipv6,
      port,
      urls,
      lanIpv4: direct.lanIpv4,
      lanIpv6: direct.lanIpv6,
      inSchedule: shouldWebUiListen(input),
      fingerprintSha256: this.fingerprint,
      usingCustomCert: this.usingCustomCert,
      tokenBits: tokenBits(token),
      accessToken: token,
      ownerAccessToken: ownerToken,
      ownerUrls,
      error: this.lastError,
    }
  }

  /** 渲染层取状态走这里:等 keystore 加载落定再取,免得启动头几十毫秒拿到空令牌(batch250) */
  async getStatusWhenReady(): Promise<WebUiStatus> {
    await keystoreService.ready()
    return this.getStatus()
  }

  async init(): Promise<void> {
    // batch250:下面要删旧密钥、定令牌,都得以 keystore 里磁盘上的内容为准——先等它加载落定
    await keystoreService.ready()
    keystoreService.deleteSecret(LEGACY_CF_TUNNEL_SECRET_KEY)
    this.ensureToken()
    this.ensureOwnerToken()
    if (!this.tick) {
      this.tick = setInterval(() => {
        void this.syncFromSettings()
      }, TICK_MS)
      this.tick.unref?.()
    }
    await this.syncFromSettings()
  }

  async shutdown(): Promise<void> {
    if (this.tick) {
      clearInterval(this.tick)
      this.tick = null
    }
    await this.stop()
  }

  async syncFromSettings(): Promise<void> {
    const want = shouldWebUiListen(this.scheduleInput())
    // batch250:令牌以 keystore 为准,等它加载落定再定(startKey 里有令牌)
    await keystoreService.ready()
    this.ensureToken()
    this.ensureOwnerToken()
    const key = this.startKey()
    if (!want) {
      await this.stop()
      this.lastStartKey = null
      return
    }
    if (this.handle && this.lastStartKey !== key) {
      await this.stop()
    } else if (
      !this.handle &&
      this.startPromise &&
      this.startingKey !== null &&
      this.startingKey !== key
    ) {
      // batch181: 在途启动用的是旧配置(如刚换了令牌)→ 等它落定并关掉,
      // 再按新键重启;直接复用会导致网关认旧令牌、界面显示新令牌(401)。
      await this.stop()
    }
    await this.start()
    this.lastStartKey = key
    this.notify()
  }

  async regenerateToken(): Promise<{ success: boolean; error?: string }> {
    // batch250:等 keystore 加载落定再落库——加载完成前写回的值会盖掉磁盘上的内容
    await keystoreService.ready()
    this.token = generateAccessToken()
    keystoreService.setSecret(WEBUI_ACCESS_TOKEN_KEY, this.token)
    this.lastStartKey = null
    await this.syncFromSettings()
    // batch113: start() 内部吞错只写 lastError — 重启失败后旧网关已停、
    // 新令牌已落库,无条件 success:true 会让 UI 显示"已重新生成"但未监听。
    // 应监听而未监听时如实返回失败(mode=off/不在时段不属失败)。
    if (shouldWebUiListen(this.scheduleInput()) && !this.handle) {
      return { success: false, error: this.lastError ?? '网关重启失败,未监听' }
    }
    return { success: true }
  }

  /**
   * batch247:「恢复默认设置」会删掉 keystore 里的令牌;内存里那份也要丢掉——
   * 不然本次会话里旧令牌一直有效、界面与托盘也还显示它,重启后才换成新令牌。
   * 丢了之后下一次 syncFromSettings 发现两处都没有,生成新令牌并重启网关。
   */
  forgetAccessToken(): void {
    this.token = ''
    this.ownerToken = ''
  }

  async openInBrowser(): Promise<{ success: boolean; url?: string; error?: string }> {
    const status = this.getStatus()
    if (!status.listening) {
      return { success: false, error: 'WebUI 未在监听。请先改为长期开启或等到定时时段。' }
    }
    const url =
      status.urls.find((u) => u.includes('127.0.0.1')) ||
      status.urls.find((u) => u.includes('[::1]')) ||
      status.urls[0]
    if (!url) return { success: false, error: '没有可打开的地址' }
    // batch247:走应用自己地址的那个入口(http 也开),并如实转告结果——
    // 以前走渲染层外链的白名单(只放 https),选了 HTTP 协议时点了没反应却报成功
    const opened = await openAppUrl(url)
    if (!opened) {
      return {
        success: false,
        url,
        error: '系统浏览器没有打开这个地址。请复制访问地址,粘贴到浏览器里打开。',
      }
    }
    return { success: true, url }
  }

  private rendererRoot(): string {
    return path.join(__dirname, '..', 'renderer')
  }

  private start(): Promise<void> {
    if (this.handle) {
      this.notify()
      return Promise.resolve()
    }
    // batch181: 并发 start 共享同一次启动(与旧 `starting` 语义一致)
    if (this.startPromise) return this.startPromise
    this.startingKey = this.startKey()
    this.startPromise = this.startInner().finally(() => {
      this.startingKey = null
      this.startPromise = null
    })
    return this.startPromise
  }

  private async startInner(): Promise<void> {
    this.lastError = null
    try {
      const s = settingsService.getSettings()
      const protocol = asProtocol(s.general.webUiProtocol)
      const bind = asBind(s.general.webUiBind)
      const ipv6 = s.general.webUiIpv6 !== false
      const token = this.ensureToken()
      if (!isUsableAccessToken(token)) {
        // batch250:拿不到可用令牌(keystore 还没加载完)就先不监听——空令牌的网关谁也进不来,
        // 界面却会显示「在监听」。keystore 加载完后下一次 sync 会再试。
        this.lastError = '访问令牌尚未就绪，网页服务暂未启动'
        log('warn', 'webui', this.lastError)
        return
      }
      let tls: TlsMaterial | undefined
      this.usingCustomCert = false
      this.fingerprint = null
      if (protocol === 'https') {
        const tlsDir = path.join(app.getPath('userData'), 'webui-tls')
        const customPaths = {
          keyPath: s.general.webUiTlsKeyPath,
          certPath: s.general.webUiTlsCertPath,
        }
        const customTls = loadTlsFromFiles(customPaths.keyPath || '', customPaths.certPath || '')
        this.usingCustomCert = customTls !== null
        if (customPaths.certPath?.trim() && customPaths.keyPath?.trim() && !customTls) {
          this.lastError = '高级证书无法读取，已回退为自签证书'
          log('warn', 'webui', this.lastError)
        }
        tls = await ensureWebUiTls(tlsDir, customPaths)
        this.fingerprint = tls.fingerprintSha256
      }
      const preferred = clampPort(s.general.webUiPort)
      const isDev =
        process.env.NODE_ENV === 'development' || Boolean(process.env.VITE_DEV_SERVER_URL)
      const devProxyUrl = isDev
        ? process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173'
        : undefined
      let lastErr: unknown
      for (let offset = 0; offset < 12; offset++) {
        // 防呆: 溢出时回绕到低端口段(1024 起),而非回到已占用的首选端口 —
        // 原实现 preferred=65535 被占时 12 次重试全撞同口,服务永不启动。
        const port =
          preferred + offset > 65535 ? 1024 + (preferred + offset - 65536) : preferred + offset
        try {
          this.handle = await startWebUiGateway({
            port,
            token,
            ownerToken: this.ownerToken || undefined,
            protocol,
            bind,
            ipv6,
            tls,
            rendererRoot: this.rendererRoot(),
            uploadsDir: path.join(resolveAppDataDir(), 'webui-uploads'),
            // batch249:暂存目录会按天清理;网页版里选的证书/私钥路径存在设置里、指向暂存目录,要保住
            protectedUploads: [s.general.webUiTlsCertPath, s.general.webUiTlsKeyPath].filter(
              (p): p is string => typeof p === 'string' && p.trim() !== '',
            ),
            devProxyUrl,
          })
          lastErr = null
          break
        } catch (err) {
          lastErr = err
          const code = (err as NodeJS.ErrnoException).code
          if (code !== 'EADDRINUSE') break
        }
      }
      if (!this.handle && lastErr) throw lastErr
    } catch (err) {
      this.lastError = errText(err)
      log('warn', 'webui', `gateway start failed: ${this.lastError}`)
    } finally {
      this.notify()
    }
  }

  private async stop(): Promise<void> {
    // batch181: 先在途启动落定,再关。否则"关掉网关"返回成功时它还没起来,
    // 随后才监听 —— 教师以为已关闭、实际端口仍暴露。
    const pending = this.startPromise
    if (pending) {
      try {
        await pending
      } catch {
        // 启动失败无需处理:下面照常走关停收尾
      }
    }
    if (!this.handle) {
      this.notify()
      return
    }
    const h = this.handle
    this.handle = null
    try {
      await h.close()
    } catch (err) {
      log('warn', 'webui', `gateway stop failed: ${errText(err)}`)
    }
    this.notify()
  }
}

export const webUiService = new WebUiService()
