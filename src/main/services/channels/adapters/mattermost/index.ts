// =============================================================
// adapters/mattermost — Mattermost 薄客户端(WS + REST posts)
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
import { MATTERMOST_MANIFEST_ID, mattermostManifest } from './manifest'

export class MattermostChannelAdapter implements ChannelAdapter {
  readonly id = MATTERMOST_MANIFEST_ID
  readonly manifest = mattermostManifest
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private connectedAt?: number
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: connect() 写入、异步收包回调读取,规则误报
  private ctx: ChannelRuntimeContext | null = null
  private lastMessageAt?: number
  private baseUrl = ''
  private botToken = ''
  private botUserId = ''
  private ws: WebSocket | null = null
  /** batch96: 当前连接的收尾入口(摘监听+关 ws+清引用;connect 内赋值) */
  private cleanupActiveSocket: (() => void) | null = null
  private seq = 1
  private stopRequested = false

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    if (!String(ctx.config.baseUrl ?? '').trim()) {
      return { ok: false, message: '服务器 URL 未填写', field: 'baseUrl' }
    }
    if (!((await ctx.getSecret('botToken')) ?? '').trim()) {
      return { ok: false, message: 'Bot Token 未配置', field: 'botToken' }
    }
    return { ok: true }
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    this.ctx = ctx
    this.stopRequested = false
    this.baseUrl = String(ctx.config.baseUrl ?? '').replace(/\/$/, '')
    this.botToken = ((await ctx.getSecret('botToken')) ?? '').trim()
    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'

    const me = await jsonFetch(`${this.baseUrl}/api/v4/users/me`, {
      headers: { Authorization: `Bearer ${this.botToken}` },
    })
    if (!me.ok) {
      const msg = `Mattermost Token 校验失败 HTTP ${me.status}: ${me.text.slice(0, 200)}`
      this.fail(ctx, msg)
      throw new Error(msg)
    }
    this.botUserId = String((me.json as { id?: string } | null)?.id ?? '')
    // batch56: 无法确定机器人 id 时自回声守卫(user_id===botUserId)永假,
    // 机器人自己的回复会被当入站再回复 → 无限循环刷爆 LLM。fail-closed 拒绝连接。
    if (!this.botUserId) {
      const msg = 'Mattermost 无法获取机器人用户 id(users/me 未返回 id),拒绝连接以防自回声循环'
      this.fail(ctx, msg)
      throw new Error(msg)
    }

    const wsUrl = `${this.baseUrl.replace(/^http/, 'ws')}/api/v4/websocket`
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, {
        headers: { Authorization: `Bearer ${this.botToken}` },
      })
      this.ws = ws
      let authed = false
      // batch96: 连接收尾统一入口 — 清引用+摘消息监听+关 ws。
      let cleanupSocket = (): void => {
        if (this.ws === ws) this.ws = null
        try {
          ws.close()
        } catch {
          /* ignore */
        }
      }
      // 认证失败统一清理(mqtt batch56 同型) — 原 error/超时只 reject
      // 不 close 不清引用: 活 ws 等迟到 hello 把状态翻回 connected 并
      // 转发幽灵入站。先 reject 再 close(close 同步触发的兜底 reject
      // 被 Promise 首个 settle 掩盖,真实错误保留)。
      const failConnect = (err: Error): void => {
        reject(err)
        cleanupSocket()
      }
      ws.on('open', () => {
        // 部分部署靠 header;再发 authentication challenge 兼容
        ws.send(
          JSON.stringify({
            seq: this.seq++,
            action: 'authentication_challenge',
            data: { token: this.botToken },
          }),
        )
      })
      const onMessage = (data: unknown): void => {
        try {
          const pkt = JSON.parse(String(data)) as {
            event?: string
            status?: string
            data?: {
              post?: string
              user_id?: string
            }
          }
          if (pkt.event === 'hello' || pkt.status === 'OK') {
            if (!authed) {
              authed = true
              this.status = 'connected'
              this.connectedAt = Date.now()
              this.detail = proxyHint(String(ctx.config.proxyUrl ?? ''))
              ctx.bridge.onStatus({
                status: 'connected',
                connectedAt: this.connectedAt,
                detail: this.detail,
              })
              resolve()
            }
          }
          if (pkt.event === 'posted' && pkt.data?.post) {
            let post: {
              id?: string
              message?: string
              user_id?: string
              channel_id?: string
            }
            try {
              post = JSON.parse(pkt.data.post)
            } catch {
              return
            }
            if (!post.message?.trim()) return
            if (post.user_id && post.user_id === this.botUserId) return
            const inbound: InboundMessage = {
              channel: this.id,
              providerMessageId: post.id || `${post.channel_id}:${Date.now()}`,
              chat: { id: String(post.channel_id ?? ''), type: 'group' },
              sender: { id: String(post.user_id ?? 'unknown') },
              text: post.message,
              attachments: [],
              receivedAt: Date.now(),
              raw: post,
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
        } catch (err) {
          log('warn', 'mattermost', `ws parse: ${err instanceof Error ? err.message : err}`)
        }
      }
      ws.on('message', onMessage)
      cleanupSocket = (): void => {
        if (this.ws === ws) this.ws = null
        try {
          // ws 类型声明未暴露 EventEmitter 方法,窄化后按事件名摘监听
          ;(ws as unknown as { removeAllListeners(event?: string): void }).removeAllListeners(
            'message',
          )
          ws.close()
        } catch {
          /* ignore */
        }
      }
      // 运行期失败经同一入口收尾(this.fail 调用)
      this.cleanupActiveSocket = cleanupSocket
      ws.on('error', (err: unknown) => {
        if (!authed) failConnect(err instanceof Error ? err : new Error(String(err)))
        else this.fail(ctx, err instanceof Error ? err.message : String(err))
      })
      ws.on('close', () => {
        if (!this.stopRequested && authed) this.fail(ctx, 'Mattermost WS 已断开')
        if (!authed) failConnect(new Error('Mattermost WS 在认证前关闭'))
      })
      setTimeout(() => {
        if (!authed) failConnect(new Error('Mattermost WS 连接超时'))
      }, 20_000)
    })
    log('info', 'mattermost', `connected ${this.baseUrl}`)
  }

  private fail(ctx: ChannelRuntimeContext, msg: string): void {
    this.status = 'error'
    this.detail = msg
    ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
    // batch96: 运行期 error 同样收尾 — 清引用+摘监听+关 ws,不留半开
    // 连接继续投递幽灵入站(mqtt batch56 同口径)。
    this.cleanupActiveSocket?.()
    this.cleanupActiveSocket = null
  }

  async disconnect(): Promise<void> {
    this.stopRequested = true
    // batch96: 统一收尾(摘监听+关 ws+清引用);无句柄时兜底关裸 ws
    if (this.cleanupActiveSocket) {
      this.cleanupActiveSocket()
      this.cleanupActiveSocket = null
    } else {
      try {
        this.ws?.close()
      } catch {
        // ignore
      }
      this.ws = null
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
    if (!this.botToken) throw new Error('Mattermost 未连接')
    const channel_id = target.chatId
    if (!channel_id) throw new Error('缺少 channel_id')
    const res = await jsonFetch(`${this.baseUrl}/api/v4/posts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.botToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel_id, message: outboundText(content) }),
    })
    if (!res.ok)
      throw new Error(`Mattermost 发送失败 HTTP ${res.status}: ${res.text.slice(0, 200)}`)
    return { messageId: (res.json as { id?: string } | null)?.id }
  }
}

export function createMattermostAdapter(): ChannelAdapter {
  return new MattermostChannelAdapter()
}

export { MATTERMOST_MANIFEST_ID, mattermostManifest }
