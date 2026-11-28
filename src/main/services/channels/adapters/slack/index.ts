// =============================================================
// adapters/slack — Slack Socket Mode 薄客户端(apps.connections.open + WS + chat.postMessage)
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
import { SLACK_MANIFEST_ID, slackManifest } from './manifest'

export class SlackChannelAdapter implements ChannelAdapter {
  readonly id = SLACK_MANIFEST_ID
  readonly manifest = slackManifest
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private connectedAt?: number
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: connect() 写入、异步收包回调读取,规则误报
  private ctx: ChannelRuntimeContext | null = null
  private lastMessageAt?: number
  private botToken = ''
  private ws: WebSocket | null = null
  private stopRequested = false
  private botUserId = ''
  // batch109: 连接代数 — connect/disconnect 递增,fetch/握手 await 后复查,
  // 停用期间完成的旧协程不得建 WS/改状态(mattermost batch96 同型)。
  private connGeneration = 0
  // batch155: 握手期中断钩子 — connect 的 WS 握手在等 hello,disconnect() 时
  // 若只关 ws 而不落定 Promise,调用方(渠道管理/设置页保存即重连)要等满
  // 20s 超时才拿到 reject,期间状态停在"连接中"。disconnect 时主动 abort。
  private abortHandshake: ((err: Error) => void) | null = null

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    if (!((await ctx.getSecret('botToken')) ?? '').trim()) {
      return { ok: false, message: 'Bot Token(xoxb) 未配置', field: 'botToken' }
    }
    if (!((await ctx.getSecret('appToken')) ?? '').trim()) {
      return { ok: false, message: 'App Token(xapp) 未配置', field: 'appToken' }
    }
    return { ok: true }
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    this.ctx = ctx
    this.stopRequested = false
    const gen = ++this.connGeneration
    const stale = (): boolean => this.stopRequested || gen !== this.connGeneration
    this.botToken = ((await ctx.getSecret('botToken')) ?? '').trim()
    const appToken = ((await ctx.getSecret('appToken')) ?? '').trim()
    if (stale()) return
    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'

    const auth = await jsonFetch('https://slack.com/api/auth.test', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.botToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: '',
    })
    if (stale()) return
    const authBody = auth.json as { ok?: boolean; user_id?: string; error?: string } | null
    if (!auth.ok || !authBody?.ok) {
      const msg = `Slack bot token 无效: ${authBody?.error || auth.text.slice(0, 200)}`
      this.fail(ctx, msg)
      throw new Error(msg)
    }
    this.botUserId = authBody.user_id || ''

    const conn = await jsonFetch('https://slack.com/api/apps.connections.open', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${appToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: '',
    })
    if (stale()) return
    const connBody = conn.json as { ok?: boolean; url?: string; error?: string } | null
    if (!conn.ok || !connBody?.ok || !connBody.url) {
      const msg = `Socket Mode 打开失败: ${connBody?.error || conn.text.slice(0, 200)}(需开启 Socket Mode 并使用 xapp 级别 App Token)`
      this.fail(ctx, msg)
      throw new Error(msg)
    }

    const socketUrl = connBody.url
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(socketUrl)
      this.ws = ws
      let ready = false
      let settled = false
      let dead = false
      // batch109: 失败路径统一收尾 — 原 reject 不 close 不清引用,
      // 迟到 hello 把状态翻回 connected 并继续投递幽灵入站。
      // batch155: 同时上报 error 状态 — 原只 reject 不改状态,握手失败后
      // getStatus() 停在 'connecting',渠道管理/连接中心状态徽标永远显示"连接中"
      // (mattermost/telegram/discord 都在同位置上报,口径不一致)。
      // 主动停用(stopRequested)不算错误:此时状态由 disconnect() 落为 disabled。
      const failConnect = (err: Error): void => {
        if (settled) return
        settled = true
        dead = true
        this.abortHandshake = null
        clearTimeout(timer)
        if (this.ws === ws) this.ws = null
        try {
          ws.close()
        } catch {
          /* ignore */
        }
        if (!this.stopRequested) {
          this.status = 'error'
          this.detail = err.message
          ctx.bridge.onStatus({ status: 'error', detail: err.message, lastErrorAt: Date.now() })
        }
        reject(err)
      }
      // 供 disconnect() 中断正在等待 hello 的握手
      this.abortHandshake = (err: Error) => failConnect(err)
      const timer = setTimeout(() => {
        failConnect(new Error('Slack Socket Mode 连接超时'))
      }, 20_000)
      ws.on('message', (data) => {
        // 已失败/已停用的旧连接: 迟到帧不改状态不投递
        // (dead 只在失败路径置位;握手成功后 settled=true 但入站须继续)
        if (dead || this.ws !== ws) return
        try {
          const pkt = JSON.parse(String(data)) as {
            type?: string
            envelope_id?: string
            payload?: {
              event?: {
                type?: string
                text?: string
                user?: string
                channel?: string
                channel_type?: string
                ts?: string
                bot_id?: string
                subtype?: string
              }
            }
          }
          if (pkt.type === 'hello') {
            if (stale()) {
              failConnect(new Error('Slack 连接已取消'))
              return
            }
            ready = true
            settled = true
            this.abortHandshake = null
            clearTimeout(timer)
            this.status = 'connected'
            this.connectedAt = Date.now()
            this.detail = proxyHint(String(ctx.config.proxyUrl ?? ''))
            ctx.bridge.onStatus({
              status: 'connected',
              connectedAt: this.connectedAt,
              detail: this.detail,
            })
            resolve()
            return
          }
          if (pkt.envelope_id) {
            ws.send(JSON.stringify({ envelope_id: pkt.envelope_id }))
          }
          const ev = pkt.payload?.event
          if (ev?.type !== 'message' || ev.bot_id || ev.subtype) return
          if (ev.user && ev.user === this.botUserId) return
          if (!ev.text?.trim() || !ev.channel) return
          const inbound: InboundMessage = {
            channel: this.id,
            providerMessageId: ev.ts || `${ev.channel}:${Date.now()}`,
            chat: {
              id: ev.channel,
              type: ev.channel_type === 'im' ? 'p2p' : 'group',
            },
            sender: { id: ev.user || 'unknown' },
            text: ev.text,
            attachments: [],
            receivedAt: Date.now(),
            raw: ev,
          }
          this.lastMessageAt = Date.now()
          ctx.bridge.onMessage(inbound)
          ctx.bridge.onStatus({
            status: 'connected',
            connectedAt: this.connectedAt,
            lastMessageAt: this.lastMessageAt,
            detail: this.detail,
          })
        } catch (err) {
          log('warn', 'slack', `ws parse: ${err instanceof Error ? err.message : err}`)
        }
      })
      ws.on('error', (err: unknown) => {
        const e = err instanceof Error ? err : new Error(String(err))
        if (!ready) {
          failConnect(e)
        } else {
          // batch109: 运行期失败须关 ws — 原只改状态,旧连接继续喂 agent
          this.fail(ctx, e.message)
          try {
            ws.close()
          } catch {
            /* ignore */
          }
        }
      })
      ws.on('close', () => {
        if (!ready) {
          failConnect(new Error('Slack WS 在 hello 前关闭'))
          return
        }
        if (!this.stopRequested && this.ws === ws) {
          this.fail(ctx, 'Slack Socket Mode 已断开')
        }
      })
    })
    log('info', 'slack', 'socket mode connected')
  }

  private fail(ctx: ChannelRuntimeContext, msg: string): void {
    this.status = 'error'
    this.detail = msg
    // batch109: 失败即清引用 — message 处理器按 this.ws 归属守卫,
    // 旧连接迟到帧不再投递(与 mqtt batch56/73 同口径)。
    this.ws = null
    ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
  }

  async disconnect(): Promise<void> {
    // batch155: 先标记停用并中断握手,再关连接 —— 顺序反过来会让
    // failConnect 把"主动停用"误报成 error(mattermost batch96 同型顺序问题)。
    this.stopRequested = true
    this.connGeneration++
    const abort = this.abortHandshake
    this.abortHandshake = null
    abort?.(new Error('Slack 连接已取消'))
    try {
      this.ws?.close()
    } catch {
      // ignore
    }
    this.ws = null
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
    if (!this.botToken) throw new Error('Slack 未连接')
    const channel = target.chatId
    if (!channel) throw new Error('缺少 channel')
    const res = await jsonFetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.botToken}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ channel, text: outboundText(content) }),
    })
    const body = res.json as { ok?: boolean; ts?: string; error?: string } | null
    if (!res.ok || !body?.ok) {
      throw new Error(body?.error || res.text.slice(0, 200) || `HTTP ${res.status}`)
    }
    return { messageId: body.ts }
  }
}

export function createSlackAdapter(): ChannelAdapter {
  return new SlackChannelAdapter()
}

export { SLACK_MANIFEST_ID, slackManifest }
