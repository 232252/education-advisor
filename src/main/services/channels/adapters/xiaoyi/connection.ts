// =============================================================
// xiaoyi/connection — single A2A WebSocket link
// =============================================================
// 生命周期(batch200,与 wecom ws-client / 元宝 ws-client 同口径):
//   - 连接代数 + 可中断的握手:disconnect() 落在握手 await 中间时,等待立即落定,
//     connect() 返回 false;迟到的 open 不会把连接建起来;
//   - 收尾走 _shared/ws-teardown:摘业务监听后保留一个 no-op error 汇。
// =============================================================

import { EventEmitter } from 'node:events'
import { hostname } from 'node:os'
import WebSocket from 'ws'
import { detachAndCloseWs } from '../_shared/ws-teardown'
import type { WsLike } from '../dingtalk/stream-client'
import { generateAuthHeaders } from './auth'
import { CONNECTION_TIMEOUT_MS, DEFAULT_WS_URL, HEARTBEAT_INTERVAL_MS } from './constants'

export interface XiaoyiWsLike extends WsLike {
  readyState?: number
}

export type XiaoyiWsFactory = (
  url: string,
  opts: { headers: Record<string, string>; rejectUnauthorized?: boolean },
) => XiaoyiWsLike

function isIpv4(host: string): boolean {
  return (
    /^(\d{1,3}\.){3}\d{1,3}$/.test(host) &&
    host.split('.').every((p) => {
      const n = Number(p)
      return n >= 0 && n <= 255
    })
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

export interface XiaoyiEndpoint {
  serverName: 'primary' | 'backup'
  wsUrl: string
  /** 该链路用 IP 直连:证书域名对不上,只能跳过 TLS 校验(仅备份链路、且需显式配置) */
  tlsVerifyOff: boolean
}

/**
 * 解析要建的链路。
 * batch200: 备份链路不再默认启用 —— 官方备份地址是裸 IP,连它必须关闭 TLS 证书
 * 校验(AK/SK 签名头与消息内容对中间人不再设防)。教师显式填写备份地址才启用,
 * 且只有 IP 直连的备份地址才跳过校验。
 */
export function resolveXiaoyiEndpoints(config: Record<string, unknown>): XiaoyiEndpoint[] {
  const primary = String(config.wsUrl ?? '').trim() || DEFAULT_WS_URL
  const endpoints: XiaoyiEndpoint[] = [
    { serverName: 'primary', wsUrl: primary, tlsVerifyOff: false },
  ]
  const backup = String(config.wsUrlBackup ?? '').trim()
  if (backup) {
    endpoints.push({ serverName: 'backup', wsUrl: backup, tlsVerifyOff: isIpv4(hostOf(backup)) })
  }
  return endpoints
}

export interface XiaoyiConnectionOptions {
  serverName: 'primary' | 'backup'
  wsUrl: string
  ak: string
  sk: string
  agentId: string
  /** 跳过 TLS 证书校验(仅 IP 直连的备份链路;见 resolveXiaoyiEndpoints) */
  tlsVerifyOff?: boolean
  onMessage: (message: Record<string, unknown>, serverName: string) => void
  onDisconnect: (serverName: string) => void
  wsFactory?: XiaoyiWsFactory
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void
}

const WS_OPEN = 1

/** disconnect() 打断了在途握手 —— 不是错误,connect() 返回 false。 */
class OpenAborted extends Error {
  constructor() {
    super('连接已关闭')
  }
}

export class XiaoyiConnection extends EventEmitter {
  private ws: XiaoyiWsLike | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  connected = false
  private stopping = false
  private connGeneration = 0
  private abortOpen: ((err: Error) => void) | null = null
  private readonly opts: XiaoyiConnectionOptions
  private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void

  constructor(opts: XiaoyiConnectionOptions) {
    super()
    this.opts = opts
    this.log = opts.log ?? (() => undefined)
  }

  get serverName(): string {
    return this.opts.serverName
  }

  get isStopped(): boolean {
    return this.stopping
  }

  async connect(): Promise<boolean> {
    this.stopping = false
    await this.cleanup()
    const gen = ++this.connGeneration
    const headers = generateAuthHeaders(this.opts.ak, this.opts.sk, this.opts.agentId)
    const rejectUnauthorized = !this.opts.tlsVerifyOff
    if (!rejectUnauthorized) {
      this.log('warn', `[${this.opts.serverName}] IP 直连链路:已跳过 TLS 证书校验`)
    }

    let ws: XiaoyiWsLike | null = null
    try {
      const socket = this.createSocket(headers, rejectUnauthorized)
      ws = socket
      this.ws = socket
      await this.awaitSocketOpen(socket)
      if (gen !== this.connGeneration) return false

      // 握手已过:此后直到收尾,socket 上始终有一个 error 监听
      // (运行期 ECONNRESET 等若无人接,就是主进程未捕获异常)
      socket.on('error', (err: Error) => {
        this.log(
          'error',
          `[${this.opts.serverName}] ${err instanceof Error ? err.message : String(err)}`,
        )
      })

      this.connected = true
      this.log('info', `[${this.opts.serverName}] connected ${this.opts.wsUrl}`)
      this.sendInit()
      this.startHeartbeat()

      socket.on('message', (data: Buffer | string) => {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
        let message: Record<string, unknown>
        try {
          message = JSON.parse(text) as Record<string, unknown>
        } catch (err) {
          this.log(
            'error',
            `[${this.opts.serverName}] JSON parse: ${err instanceof Error ? err.message : String(err)}`,
          )
          return
        }
        try {
          this.opts.onMessage(message, this.opts.serverName)
        } catch (err) {
          // 消费方抛错不能冒充「JSON 解析失败」,也不能变成未捕获异常
          this.log(
            'error',
            `[${this.opts.serverName}] message handler threw: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
      })
      socket.on('close', () => this.onClose(socket))
      return true
    } catch (err) {
      if (err instanceof OpenAborted) return false
      this.connected = false
      this.log(
        'error',
        `[${this.opts.serverName}] connect failed: ${err instanceof Error ? err.message : String(err)}`,
      )
      // 握手失败:收尾本次套接字(保留 error 汇),不留无监听的死连接
      if (ws && this.ws === ws) this.closeSocket()
      return false
    }
  }

  private createSocket(headers: Record<string, string>, rejectUnauthorized: boolean): XiaoyiWsLike {
    if (this.opts.wsFactory) {
      return this.opts.wsFactory(this.opts.wsUrl, { headers, rejectUnauthorized })
    }
    // 静态 import 而非运行时 require:只有 ESM 导入能被 vi.mock('ws') 替换(batch197)。
    // ws 的 ESM 包装层类型对 options 收得较窄,按本模块的最小接口构造。
    const WsCtor = WebSocket as unknown as new (
      url: string,
      opts?: {
        headers?: Record<string, string>
        rejectUnauthorized?: boolean
        handshakeTimeout?: number
      },
    ) => XiaoyiWsLike
    return new WsCtor(this.opts.wsUrl, {
      headers,
      rejectUnauthorized,
      handshakeTimeout: CONNECTION_TIMEOUT_MS,
    })
  }

  /** 等握手;open / error / 超时 / disconnect() 任一发生即落定,并摘掉自己的监听。 */
  private awaitSocketOpen(ws: XiaoyiWsLike): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (err: Error | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        ws.off('open', onOpen)
        ws.off('error', onError)
        if (this.abortOpen === abort) this.abortOpen = null
        if (err) reject(err)
        else resolve()
      }
      const onOpen = (): void => finish(null)
      const onError = (err: Error): void => finish(err)
      const abort = (err: Error): void => finish(err)
      const timer = setTimeout(
        () => finish(new Error('xiaoyi WS open timeout')),
        CONNECTION_TIMEOUT_MS,
      )
      this.abortOpen = abort
      ws.on('open', onOpen)
      ws.on('error', onError)
    })
  }

  private onClose(ws: XiaoyiWsLike): void {
    // 只处理当前连接的 close(已被换下的旧连接迟到事件不算)
    if (this.ws !== ws) return
    this.connected = false
    this.ws = null
    this.stopHeartbeat()
    if (!this.stopping) this.opts.onDisconnect(this.opts.serverName)
  }

  async disconnect(): Promise<void> {
    this.stopping = true
    // 先打断在途握手,再收尾
    this.connGeneration++
    this.abortOpen?.(new OpenAborted())
    this.abortOpen = null
    await this.cleanup()
    this.log('info', `[${this.opts.serverName}] disconnected`)
  }

  sendJson(data: Record<string, unknown>): boolean {
    const ws = this.ws
    if (!ws || !this.connected) return false
    if (ws.readyState != null && ws.readyState !== WS_OPEN) return false
    try {
      ws.send(JSON.stringify(data))
      return true
    } catch (err) {
      this.log(
        'error',
        `[${this.opts.serverName}] send: ${err instanceof Error ? err.message : String(err)}`,
      )
      return false
    }
  }

  private sendInit(): void {
    this.sendJson({
      msgType: 'clawd_bot_init',
      agentId: this.opts.agentId,
      msgDetail: JSON.stringify({
        agentId: this.opts.agentId,
        hostname: hostname(),
      }),
    })
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      this.sendJson({
        msgType: 'heartbeat',
        agentId: this.opts.agentId,
        msgDetail: JSON.stringify({ timestamp: Date.now() }),
      })
    }, HEARTBEAT_INTERVAL_MS)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  /** 摘业务监听 → 保留一个 no-op error 汇 → 关闭;引用一并清掉。 */
  private closeSocket(): void {
    const ws = this.ws
    this.ws = null
    this.connected = false
    if (ws) detachAndCloseWs(ws, 1000, 'client-stop')
  }

  private async cleanup(): Promise<void> {
    this.stopHeartbeat()
    this.closeSocket()
  }
}
