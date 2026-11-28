// =============================================================
// adapters/telegram — Telegram Bot 薄客户端(getUpdates 长轮询 + sendMessage)
// =============================================================

import type {
  ChannelConfigValidation,
  ChannelRunStatus,
  InboundMessage,
  OutboundContent,
  PushTarget,
  ReplySession,
} from '@shared/types'
import { log } from '../../../../utils/logger'
import type { ChannelAdapter, ChannelRuntimeContext } from '../../types'
import { jsonFetch, outboundText, proxyHint } from '../_shared/bot-http'
import { createBackoffState, nextBackoffDelay, resetBackoff } from '../_shared/reconnect'
import { TELEGRAM_MANIFEST_ID, telegramManifest } from './manifest'

type TgUpdate = {
  update_id: number
  message?: {
    message_id: number
    text?: string
    chat: { id: number; type: string; title?: string }
    from?: { id: number; username?: string; first_name?: string }
  }
}

/** Telegram 单条消息文本上限(按 UTF-16 单元计) */
const TELEGRAM_TEXT_LIMIT = 4096

/**
 * batch78: 按 UTF-16 单元预算截断到码点边界 — 原 slice(0,4096) 在第 4096
 * 单元恰为 emoji 高代理时劈开代理对产生 lone surrogate,Telegram 拒收/乱码
 * (feishu/dingtalk 已码点截断,telegram 漏网)。超限时回退一个单元保住完整码点。
 */
export function truncateTelegramText(text: string, limit = TELEGRAM_TEXT_LIMIT): string {
  if (text.length <= limit) return text
  let end = limit
  // 截断点落在高代理上(其后是低代理) → 回退一格,不劈开代理对
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return text.slice(0, end)
}

export class TelegramChannelAdapter implements ChannelAdapter {
  readonly id = TELEGRAM_MANIFEST_ID
  readonly manifest = telegramManifest
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private connectedAt?: number
  private lastMessageAt?: number
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: connect() 写入、异步收包回调读取,规则误报
  private ctx: ChannelRuntimeContext | null = null
  private token = ''
  private apiBase = 'https://api.telegram.org'
  private offset = 0
  private stopRequested = false
  private loopPromise: Promise<void> | null = null
  // batch80: 连接代数 — 防 disconnect→connect 重置 stopRequested 后旧循环存活,
  // 两循环共享 offset 重复投递(同 matrix batch57)。
  private connGeneration = 0
  // 合并自 feat/connection-center-more-channels:长轮询异常按共享退避表重试
  // (1s→2s→5s→10s→30s,封顶后每 60s 一次),取代原先固定的 3s。
  private pollBackoff = createBackoffState({
    delaysMs: [1_000, 2_000, 5_000, 10_000, 30_000],
    maxAttempts: 100,
  })
  // batch201: 退避睡眠的句柄 —— disconnect() 立即唤醒,不必等循环睡完最长 60s
  // (ChannelManager.stop 也在等这个 disconnect)。
  private sleepTimer: ReturnType<typeof setTimeout> | null = null
  private sleepWake: (() => void) | null = null

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    const token = ((await ctx.getSecret('botToken')) ?? '').trim()
    if (!token) return { ok: false, message: 'Bot Token 未配置', field: 'botToken' }
    return { ok: true }
  }

  private api(method: string): string {
    return `${this.apiBase}/bot${this.token}/${method}`
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    this.ctx = ctx
    this.stopRequested = false
    this.token = ((await ctx.getSecret('botToken')) ?? '').trim()
    this.apiBase = String(ctx.config.apiBase ?? 'https://api.telegram.org').replace(/\/$/, '')
    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'

    const me = await jsonFetch(this.api('getMe'))
    const ok = (me.json as { ok?: boolean } | null)?.ok
    if (!me.ok || !ok) {
      const msg = `Telegram Token 校验失败: ${me.text.slice(0, 200)}`
      this.status = 'error'
      this.detail = msg
      ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
      throw new Error(msg)
    }

    this.status = 'connected'
    this.connectedAt = Date.now()
    this.detail = proxyHint(String(ctx.config.proxyUrl ?? ''))
    ctx.bridge.onStatus({
      status: 'connected',
      connectedAt: this.connectedAt,
      detail: this.detail,
    })
    const gen = ++this.connGeneration
    // batch201: 新连接是新一轮,退避从头算(原实现断开重连后接着上次的档位)
    resetBackoff(this.pollBackoff)
    this.loopPromise = this.pollLoop(ctx, gen)
    log('info', 'telegram', 'long-poll started')
  }

  /** 退避睡眠:disconnect() 可立即唤醒。 */
  private sleepInterruptible(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.sleepTimer = null
        this.sleepWake = null
        resolve()
      }
      this.sleepWake = done
      this.sleepTimer = setTimeout(done, ms)
    })
  }

  private wakeSleep(): void {
    if (this.sleepTimer) clearTimeout(this.sleepTimer)
    this.sleepTimer = null
    const wake = this.sleepWake
    this.sleepWake = null
    wake?.()
  }

  private async pollLoop(ctx: ChannelRuntimeContext, gen: number): Promise<void> {
    // batch80: 代数失配(已重连)即退出 — 共享 stopRequested 会被新 connect 重置,
    // 旧循环靠它永不退出,两循环共享 offset 重复投递。
    const stale = (): boolean => this.stopRequested || gen !== this.connGeneration
    while (!stale()) {
      try {
        const res = await jsonFetch(`${this.api('getUpdates')}?timeout=25&offset=${this.offset}`, {
          timeoutMs: 35_000,
        })
        // 在途 getUpdates 返回时可能已 disconnect→reconnect,旧循环不得再投递
        if (stale()) return
        const body = res.json as { ok?: boolean; result?: TgUpdate[] } | null
        if (!res.ok || !body?.ok) {
          throw new Error(res.text.slice(0, 200) || `HTTP ${res.status}`)
        }
        for (const u of body.result ?? []) {
          this.offset = u.update_id + 1
          const m = u.message
          if (!m?.text) continue
          const chatType = m.chat.type === 'private' ? 'p2p' : 'group'
          const inbound: InboundMessage = {
            channel: this.id,
            providerMessageId: String(m.message_id),
            chat: { id: String(m.chat.id), type: chatType },
            sender: {
              id: String(m.from?.id ?? m.chat.id),
              name: m.from?.username || m.from?.first_name,
            },
            text: m.text,
            attachments: [],
            receivedAt: Date.now(),
            raw: u,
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
        if (stale()) return
        const msg = err instanceof Error ? err.message : String(err)
        log('warn', 'telegram', `poll error: ${msg}`)
        this.detail = `长轮询异常,将重试: ${msg}`
        const delay = nextBackoffDelay(this.pollBackoff) ?? 60_000
        ctx.bridge.onStatus({
          status: 'connected',
          connectedAt: this.connectedAt,
          detail: this.detail,
          degraded: true,
          lastErrorAt: Date.now(),
          reconnectAttempt: this.pollBackoff.attempts,
        })
        await this.sleepInterruptible(delay)
        continue
      }
      resetBackoff(this.pollBackoff)
    }
  }

  async disconnect(): Promise<void> {
    this.stopRequested = true
    this.ctx = null
    this.status = 'disabled'
    // batch201: 先打断退避睡眠,否则下面这次 await 要等循环睡完(最长 60s)
    this.wakeSleep()
    // batch80: 按句柄身份收尾 — 等待期间可能已 reconnect(新循环句柄),
    // 旧 disconnect 迟到收尾不得抹掉新句柄,否则下次 disconnect 不等待新循环。
    const pending = this.loopPromise
    await pending?.catch(() => undefined)
    if (this.loopPromise === pending) this.loopPromise = null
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

  async createReplySession(msg: InboundMessage, placeholderText: string): Promise<ReplySession> {
    const sent = await this.sendReply(msg, { kind: 'text', text: placeholderText })
    const messageId = sent.messageId
    const chatId = msg.chat.id
    let closed = false
    const edit = async (text: string) => {
      if (closed || !messageId) return
      const res = await jsonFetch(this.api('editMessageText'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: Number(messageId),
          text: truncateTelegramText(text),
        }),
      })
      // batch51: 查信封(与 push 同口径) — 编辑失败(限流/网络/消息已删)
      // 原先静默吞掉,finalize 假成功,用户永远看到占位消息。
      const body = res.json as { ok?: boolean; description?: string } | null
      if (!res.ok || !body?.ok) {
        // batch93: "message is not modified" 是良性错误 — 最后一次 update
        // 与 finalize 文本相同是常态(都取 execution.output),Telegram 对
        // 同文本报 ok:false。原先抛错 → pipeline catch 走 fail 用错误提示
        // 覆盖已显示的正确回复。vendor/dsh-im 同口径视为成功。
        if (body?.description?.includes('message is not modified')) return
        throw new Error(body?.description || res.text.slice(0, 200) || `HTTP ${res.status}`)
      }
    }
    return {
      update: async (fullText) => edit(fullText),
      finalize: async (finalText) => {
        await edit(finalText)
        closed = true
      },
      fail: async (errorText) => {
        await edit(errorText)
        closed = true
      },
    }
  }

  async push(target: PushTarget, content: OutboundContent): Promise<{ messageId?: string }> {
    if (!this.token) throw new Error('Telegram 未连接')
    const chatId = target.chatId
    if (!chatId) throw new Error('缺少 chatId')
    const res = await jsonFetch(this.api('sendMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: truncateTelegramText(outboundText(content)),
      }),
    })
    const body = res.json as {
      ok?: boolean
      result?: { message_id?: number }
      description?: string
    } | null
    if (!res.ok || !body?.ok) {
      throw new Error(body?.description || res.text.slice(0, 200) || `HTTP ${res.status}`)
    }
    return {
      messageId: body.result?.message_id != null ? String(body.result.message_id) : undefined,
    }
  }
}

export function createTelegramAdapter(): ChannelAdapter {
  return new TelegramChannelAdapter()
}

export { TELEGRAM_MANIFEST_ID, telegramManifest }
