// =============================================================
// adapters/discord — Discord Bot 薄客户端(Gateway WS + REST)
// 官方 Bot Token;国内常需系统代理。Message Content Intent 须在开发者后台开启。
// =============================================================

import type {
  ChannelConfigValidation,
  ChannelRunStatus,
  InboundMessage,
  OutboundContent,
  PushTarget,
} from '@shared/types'
import WebSocket from 'ws'
import { log } from '../../../../utils/logger'
import type { ChannelAdapter, ChannelRuntimeContext } from '../../types'
import { jsonFetch, outboundText, proxyHint } from '../_shared/bot-http'
import { DISCORD_MANIFEST_ID, discordManifest } from './manifest'

const API = 'https://discord.com/api/v10'
const INTENTS = (1 << 9) | (1 << 12) | (1 << 15) // GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT

/** Discord 单条消息文本上限(按 UTF-16 单元计) */
const DISCORD_TEXT_LIMIT = 2000

/**
 * batch82: 按 UTF-16 单元预算截断到码点边界 — 原 slice(0,2000) 在第 2000
 * 单元恰为 emoji 高代理时劈开代理对产生 lone surrogate,Discord API 400
 * 整条发送失败(telegram batch78 同类已修,discord 漏网)。超限回退一个单元。
 */
function truncateDiscordText(text: string, limit = DISCORD_TEXT_LIMIT): string {
  if (text.length <= limit) return text
  let end = limit
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return text.slice(0, end)
}

export class DiscordChannelAdapter implements ChannelAdapter {
  readonly id = DISCORD_MANIFEST_ID
  readonly manifest = discordManifest
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private connectedAt?: number
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: connect() 写入、异步收包回调读取,规则误报
  private ctx: ChannelRuntimeContext | null = null
  private lastMessageAt?: number
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private sequence: number | null = null
  private token = ''
  private stopRequested = false
  // batch94: 心跳 ACK 看门狗(QQ batch85 同型) — 只发 op1 从不校验 op11,
  // TCP 半开时 close 永不触发,状态卡 connected 渠道静默失聪。
  private missedAcks = 0
  private static readonly MAX_MISSED_ACKS = 2
  // batch94: 断线自动重连(email batch92/wecom batch80 同型)。
  private reconnecting = false
  private gaveUp = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectWake: (() => void) | null = null
  private static readonly MAX_RECONNECT_ATTEMPTS = 8

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    const token = ((await ctx.getSecret('botToken')) ?? '').trim()
    if (!token) return { ok: false, message: 'Bot Token 未配置', field: 'botToken' }
    return { ok: true }
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    this.ctx = ctx
    this.stopRequested = false
    // batch94: 新连接复位重连守护(手动重连允许重新尝试)。
    this.gaveUp = false
    this.reconnectAttempts = 0
    this.token = ((await ctx.getSecret('botToken')) ?? '').trim()
    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'

    const me = await jsonFetch(`${API}/users/@me`, {
      headers: { Authorization: `Bot ${this.token}` },
    })
    if (!me.ok) {
      const msg = `Discord Token 校验失败 HTTP ${me.status}: ${me.text.slice(0, 200)}`
      this.fail(ctx, msg)
      throw new Error(msg)
    }

    const gw = await jsonFetch(`${API}/gateway`)
    const url =
      typeof (gw.json as { url?: string } | null)?.url === 'string'
        ? `${(gw.json as { url: string }).url}/?v=10&encoding=json`
        : 'wss://gateway.discord.gg/?v=10&encoding=json'

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url)
      this.ws = ws
      let identified = false
      // batch51: 失败路径统一清理 — 原 op:9/error/超时 reject 不关 ws、
      // 不清心跳,"失败"的连接留着活套接字与永久心跳,重试累积泄漏。
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null
      const failConnect = (err: Error): void => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer)
          timeoutTimer = null
        }
        this.clearHeartbeat()
        // 先 reject 再 close: close 会同步触发 close 处理器,其兜底 reject
        // 若先执行会掩盖真实错误原因(Promise 以首个 settle 为准)。
        reject(err)
        try {
          ws.close()
        } catch {
          /* ignore */
        }
      }
      ws.on('open', () => log('info', 'discord', 'gateway open'))
      ws.on('message', (data) => {
        try {
          const pkt = JSON.parse(String(data)) as {
            op: number
            d?: unknown
            s?: number | null
            t?: string | null
          }
          if (typeof pkt.s === 'number') this.sequence = pkt.s
          // batch94: op11 心跳 ACK — 清零看门狗计数。
          if (pkt.op === 11) this.missedAcks = 0
          if (pkt.op === 10) {
            const hi = (pkt.d as { heartbeat_interval: number }).heartbeat_interval
            this.startHeartbeat(hi)
            ws.send(
              JSON.stringify({
                op: 2,
                d: {
                  token: this.token,
                  intents: INTENTS,
                  properties: {
                    os: 'windows',
                    browser: 'education-advisor',
                    device: 'education-advisor',
                  },
                },
              }),
            )
          } else if (pkt.op === 0 && pkt.t === 'READY') {
            identified = true
            if (timeoutTimer) {
              clearTimeout(timeoutTimer)
              timeoutTimer = null
            }
            this.status = 'connected'
            this.connectedAt = Date.now()
            const hint = proxyHint(String(ctx.config.proxyUrl ?? ''))
            this.detail = hint
            ctx.bridge.onStatus({
              status: 'connected',
              connectedAt: this.connectedAt,
              detail: this.detail,
            })
            resolve()
          } else if (pkt.op === 0 && pkt.t === 'MESSAGE_CREATE') {
            this.onMessageCreate(ctx, pkt.d as Record<string, unknown>)
          } else if (pkt.op === 9) {
            failConnect(new Error('Discord IDENTIFY 被拒绝(invalid session)'))
          }
        } catch (err) {
          log('warn', 'discord', `gateway parse: ${err instanceof Error ? err.message : err}`)
        }
      })
      ws.on('error', (err: unknown) => {
        if (!identified) failConnect(err instanceof Error ? err : new Error(String(err)))
        else {
          const msg = err instanceof Error ? err.message : String(err)
          this.status = 'error'
          this.detail = msg
          ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
          // batch94: 运行期 error 后 ws 通常随之 close;若半开不 close,
          // 主动关闭走重连(归属守卫防误关新连接)。
          if (this.ws === ws && !this.stopRequested) {
            try {
              ws.close()
            } catch {
              /* ignore */
            }
          }
        }
      })
      ws.on('close', () => {
        // batch94: 归属守卫 — 旧连接的迟到 close 不得清新连接的心跳/状态。
        if (this.ws !== ws) return
        this.clearHeartbeat()
        this.ws = null
        if (!this.stopRequested && identified) {
          this.status = 'error'
          this.detail = 'Discord Gateway 已断开,正在自动重连…'
          ctx.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
          // batch94: 原仅置 error 无重连 — 网络瞬断/合盖睡眠后渠道永久失聪。
          this.scheduleReconnect(ctx)
        }
        if (!identified) reject(new Error('Discord Gateway 在 READY 前关闭'))
      })
      timeoutTimer = setTimeout(() => {
        if (!identified) failConnect(new Error('Discord Gateway 连接超时'))
      }, 20_000)
    })
  }

  private onMessageCreate(ctx: ChannelRuntimeContext, d: Record<string, unknown>): void {
    if (d.author && typeof d.author === 'object' && (d.author as { bot?: boolean }).bot) return
    const content = typeof d.content === 'string' ? d.content : ''
    if (!content.trim()) return
    const author = d.author as { id?: string; username?: string } | undefined
    const channelId = String(d.channel_id ?? '')
    const guildId = d.guild_id ? String(d.guild_id) : ''
    const inbound: InboundMessage = {
      channel: this.id,
      providerMessageId: String(d.id ?? `${channelId}:${Date.now()}`),
      chat: { id: channelId, type: guildId ? 'group' : 'p2p' },
      sender: { id: String(author?.id ?? 'unknown'), name: author?.username },
      text: content,
      attachments: [],
      receivedAt: Date.now(),
      raw: d,
    }
    this.lastMessageAt = Date.now()
    ctx.bridge.onMessage(inbound)
    ctx.bridge.onStatus({
      status: 'connected',
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAt,
      detail: this.detail,
    })
  }

  private startHeartbeat(interval: number): void {
    this.clearHeartbeat()
    this.missedAcks = 0
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws
      if (!ws) return
      // batch94: 上一拍已丢 ACK,本拍仍无 ACK(连续 2 拍)→ 判定半开,
      // 主动 close 走重连(QQ batch85 同型;原只发不校验永不重连)。
      if (this.missedAcks >= DiscordChannelAdapter.MAX_MISSED_ACKS - 1) {
        log('warn', 'discord', `heartbeat ACK missed x${this.missedAcks}, reconnecting`)
        try {
          ws.close()
        } catch {
          /* ignore */
        }
        return
      }
      this.missedAcks++
      ws.send(JSON.stringify({ op: 1, d: this.sequence }))
    }, interval)
  }

  // batch94: 指数退避重连(与 email batch92 同型;connect 自带 token 校验,
  // 失败走 catch 继续退避;stop 清 timer 时须唤醒挂起 Promise)。
  private scheduleReconnect(ctx: ChannelRuntimeContext): void {
    if (this.stopRequested || this.gaveUp || this.reconnecting) return
    if (this.reconnectAttempts >= DiscordChannelAdapter.MAX_RECONNECT_ATTEMPTS) {
      this.gaveUp = true
      this.status = 'error'
      this.detail = 'Discord 多次重连失败,已停止自动重试;请检查网络/代理后重新启用渠道。'
      ctx.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
      log('warn', 'discord', 'reconnect gave up')
      return
    }
    this.reconnecting = true
    const attempt = ++this.reconnectAttempts
    const delay = this.reconnectDelayMs(attempt)
    log('info', 'discord', `reconnect attempt ${attempt} in ${delay}ms`)
    void (async () => {
      // batch108: 成功标志 — 原 finally 无条件续退避,成功路径也再 schedule,
      // connect 覆盖旧活 WS 不关闭 → 连接无限累积消息 N 倍投递。
      let succeeded = false
      try {
        await new Promise<void>((resolve) => {
          this.reconnectWake = resolve
          this.reconnectTimer = setTimeout(resolve, delay)
        })
        this.reconnectTimer = null
        this.reconnectWake = null
        if (this.stopRequested) return
        await this.connect(ctx)
        if (this.stopRequested) {
          // 重建在途时 disconnect: 迟到的连接立即收尾。
          await this.disconnect()
          return
        }
        this.reconnectAttempts = 0
        succeeded = true
        log('info', 'discord', 'reconnected')
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        log('warn', 'discord', `reconnect failed: ${msg}`)
      } finally {
        this.reconnecting = false
        if (!succeeded && !this.stopRequested && !this.gaveUp) this.scheduleReconnect(ctx)
      }
    })()
  }

  // 测试可覆写缩短退避;生产 5s 起步指数封顶 60s(与 wecom/email 同口径)。
  private reconnectDelayMs(attempt: number): number {
    return Math.min(5000 * 2 ** (attempt - 1), 60_000)
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private fail(ctx: ChannelRuntimeContext, msg: string): void {
    this.status = 'error'
    this.detail = msg
    ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
  }

  async disconnect(): Promise<void> {
    this.stopRequested = true
    // batch94: 停止重连守护 — 唤醒退避挂起(只清 timer 不唤醒会让
    // reconnecting 永真,下次 connect 后守护失效;batch80 同型)。
    this.gaveUp = false
    this.reconnectAttempts = 0
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.reconnectWake?.()
    this.reconnectWake = null
    this.clearHeartbeat()
    const ws = this.ws
    this.ws = null
    try {
      ws?.close()
    } catch {
      // ignore
    }
    this.ctx = null
    this.status = 'disabled'
  }

  getStatus() {
    return {
      status: this.status,
      detail: this.detail,
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAt,
    }
  }

  async sendReply(msg: InboundMessage, content: OutboundContent): Promise<{ messageId?: string }> {
    return this.push({ chatId: msg.chat.id }, content)
  }

  async push(target: PushTarget, content: OutboundContent): Promise<{ messageId?: string }> {
    if (!this.token) throw new Error('Discord 未连接')
    const channelId = target.chatId
    if (!channelId) throw new Error('缺少 channelId')
    const res = await jsonFetch(`${API}/channels/${channelId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: truncateDiscordText(outboundText(content)) }),
    })
    if (!res.ok) throw new Error(`Discord 发送失败 HTTP ${res.status}: ${res.text.slice(0, 200)}`)
    const id = (res.json as { id?: string } | null)?.id
    return { messageId: id }
  }
}

export function createDiscordAdapter(): ChannelAdapter {
  return new DiscordChannelAdapter()
}

export { DISCORD_MANIFEST_ID, discordManifest }
