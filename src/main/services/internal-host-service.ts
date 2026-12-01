// =============================================================
// 桌面内部 Host — 主进程内 / 仅 127.0.0.1 随机端口 / 同源 HTTP+WS
// 主窗口通过 /bootstrap 换取 HttpOnly Cookie；无 app://、无 WS shim。
// =============================================================

import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { resolveAppDataDir } from './paths'
import { type GatewayHandle, startWebUiGateway } from './webui/gateway'
import { generateAccessToken, tokensFromRequest } from './webui/security'

export interface InternalHostHandle {
  /** 实际绑定的随机端口；只供主进程创建同源入口。 */
  port: number
  close: () => Promise<void>
}

interface ActiveHost extends InternalHostHandle {
  token: string
  clientId: string
}

function sameToken(got: string | undefined, expected: string): boolean {
  if (!got || got.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

export class InternalHostService {
  private active: ActiveHost | null = null
  private starting: Promise<InternalHostHandle> | null = null
  private stopRequested = false
  private devProxyUrl?: string

  constructor(
    private readonly options: {
      rendererRoot?: string
      uploadsDir?: string
      devProxyUrl?: string
    } = {},
  ) {}

  async start(devProxyUrl?: string): Promise<InternalHostHandle> {
    if (this.stopRequested) throw new Error('internal host is shutting down')
    if (this.active) return this.active
    if (this.starting) return this.starting
    this.stopRequested = false
    this.devProxyUrl = devProxyUrl
    const token = generateAccessToken()
    const clientId = randomUUID()
    this.starting = startWebUiGateway({
      port: 0,
      token,
      protocol: 'http',
      bind: 'loopback',
      ipv6: false,
      rendererRoot: this.options.rendererRoot ?? path.join(__dirname, '..', 'renderer'),
      uploadsDir:
        this.options.uploadsDir ?? path.join(resolveAppDataDir(), 'internal-host-uploads'),
      tokenCookieName: 'ea_internal_k',
      clientCookieName: 'ea_internal_cid',
      bootstrapOnlyToken: true,
      devProxyUrl: this.options.devProxyUrl ?? this.devProxyUrl,
      surface: 'internal-host',
      clientIdForRequest: (req) =>
        tokensFromRequest(req, 'ea_internal_k').some((presented) => sameToken(presented, token))
          ? clientId
          : undefined,
      principalForRequest: (req) =>
        tokensFromRequest(req, 'ea_internal_k').some((presented) => sameToken(presented, token))
          ? 'host'
          : undefined,
    })
      .then((gateway: GatewayHandle) => {
        const host: ActiveHost = { port: gateway.port, token, clientId, close: gateway.close }
        if (this.stopRequested) {
          return host.close().then(() => {
            throw new Error('internal host is shutting down')
          })
        }
        this.active = host
        return host
      })
      .finally(() => {
        this.starting = null
      })
    return this.starting
  }

  /** 主窗口直接加载的同源入口；token 仅用于首次换取 HttpOnly Cookie。 */
  entryUrl(): string {
    const host = this.active
    if (!host) throw new Error('internal host unavailable')
    return `http://127.0.0.1:${host.port}/bootstrap?k=${encodeURIComponent(host.token)}`
  }

  /** bootstrap 完成后的干净同源首页；用于重试，不再携带一次性 token。 */
  pageUrl(): string {
    const host = this.active
    if (!host) throw new Error('internal host unavailable')
    return `http://127.0.0.1:${host.port}/`
  }

  async stop(): Promise<void> {
    this.stopRequested = true
    const pending = this.starting
    if (pending) {
      try {
        await pending
      } catch {
        // 启动失败无需额外处理；下面继续清理已取得的 handle。
      }
    }
    const host = this.active
    this.active = null
    await host?.close()
  }
}

export const internalHostService = new InternalHostService()
