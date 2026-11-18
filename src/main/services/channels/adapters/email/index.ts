// =============================================================
// adapters/email — 邮件薄客户端(SMTP 发信 + IMAP IDLE/轮询收信)
// 依赖: nodemailer(出站) + imapflow(入站)。缺依赖时给出可读错误。
// =============================================================

import type {
  ChannelConfigValidation,
  ChannelRunStatus,
  InboundMessage,
  OutboundContent,
  PushTarget,
} from '@shared/types'
import { log } from '../../../../utils/logger'
import type { ChannelAdapter, ChannelRuntimeContext } from '../../types'
import { EMAIL_MANIFEST_ID, emailManifest } from './manifest'
import { extractMimeText } from './mime-text'

type ImapFlowLike = {
  connect(): Promise<void>
  logout(): Promise<void>
  mailboxOpen(path: string): Promise<{ exists?: number; uidNext?: number }>
  idle(): Promise<void>
  fetch(
    range: string | { uid: string },
    opts: Record<string, unknown>,
  ): AsyncIterable<{
    uid: number
    envelope?: {
      messageId?: string
      subject?: string
      from?: Array<{ address?: string; name?: string }>
    }
    source?: Buffer
  }>
  messageFlagsAdd(uid: number | string, flags: string[]): Promise<boolean>
  on(event: string, cb: (...args: unknown[]) => void): void
  usable: boolean
}

export class EmailChannelAdapter implements ChannelAdapter {
  readonly id = EMAIL_MANIFEST_ID
  readonly manifest = emailManifest
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private connectedAt?: number
  private lastMessageAt?: number
  private ctx: ChannelRuntimeContext | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private imap: ImapFlowLike | null = null
  private idleAbort = false
  private seenUids = new Set<number>()
  // batch79: 打开邮箱时的 uidNext 基线 — 初始 UID 标记失败时,
  // 低于基线的历史邮件不得当新信投递(防全量回放+自动回信骚扰)。
  private baselineUidNext: number | undefined
  private inboundMode: 'idle' | 'poll' | 'smtp-only' = 'smtp-only'
  // batch92: IMAP 运行期断线自动重连(imapflow 不自动重连,断线后
  // usable=false,poll tick 静默跳过 → 渠道假活)。参照 wecom batch49/80。
  private connGeneration = 0
  private stopped = true
  private reconnecting = false
  private gaveUp = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  // batch80 同型: stop 清退避 timer 时须唤醒挂起 Promise,否则守护永真。
  private reconnectWake: (() => void) | null = null
  private password = ''
  private static readonly MAX_RECONNECT_ATTEMPTS = 8

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    for (const field of ['imapHost', 'smtpHost', 'username'] as const) {
      if (!String(ctx.config[field] ?? '').trim()) {
        return { ok: false, message: `${field} 未填写`, field }
      }
    }
    const password = ((await ctx.getSecret('password')) ?? '').trim()
    if (!password) return { ok: false, message: '授权码/密码未配置', field: 'password' }
    return { ok: true }
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    this.ctx = ctx
    this.idleAbort = false
    // batch92: 新连接代数 — 旧客户端的 close/error 迟到事件按归属丢弃。
    this.connGeneration++
    this.stopped = false
    this.gaveUp = false
    this.reconnectAttempts = 0
    // batch97: 新代数从干净重连状态开始(跨代旧协程已放弃复位职责)
    this.reconnecting = false
    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'

    const password = ((await ctx.getSecret('password')) ?? '').trim()
    this.password = password
    try {
      const nodemailer = (await import('nodemailer')) as unknown as {
        createTransport: (opts: Record<string, unknown>) => {
          verify: () => Promise<boolean>
        }
      }
      const transporter = nodemailer.createTransport({
        host: String(ctx.config.smtpHost),
        port: Number(ctx.config.smtpPort ?? 465),
        secure: Number(ctx.config.smtpPort ?? 465) === 465,
        auth: { user: String(ctx.config.username), pass: password },
      })
      await transporter.verify()
    } catch (err) {
      const msg =
        err instanceof Error && /Cannot find module|nodemailer/.test(err.message)
          ? '未安装 nodemailer:请执行 npm i nodemailer'
          : err instanceof Error
            ? err.message
            : String(err)
      this.status = 'error'
      this.detail = msg
      ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
      throw new Error(msg)
    }

    // IMAP 入站:优先 IDLE,失败则轮询;再失败则 SMTP-only 降级
    try {
      await this.startImapInbound(ctx, password)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log('warn', 'email', `IMAP inbound failed, SMTP-only: ${msg}`)
      this.inboundMode = 'smtp-only'
      this.detail = `SMTP 已验证;IMAP 入站失败(${msg}),仅可主动发信。`
      this.status = 'connected'
      this.connectedAt = Date.now()
      ctx.bridge.onStatus({
        status: 'connected',
        connectedAt: this.connectedAt,
        detail: this.detail,
        degraded: true,
      })
      return
    }

    this.status = 'connected'
    this.connectedAt = Date.now()
    this.detail =
      this.inboundMode === 'idle' ? 'SMTP + IMAP IDLE 双向已就绪' : 'SMTP + IMAP 轮询收信已就绪'
    ctx.bridge.onStatus({
      status: 'connected',
      connectedAt: this.connectedAt,
      detail: this.detail,
      degraded: this.inboundMode !== 'idle',
    })
    log('info', 'email', `connected mode=${this.inboundMode}`)
  }

  private async startImapInbound(
    ctx: ChannelRuntimeContext,
    password: string,
    gen: number = this.connGeneration,
  ): Promise<void> {
    let ImapFlowCtor: new (opts: Record<string, unknown>) => ImapFlowLike
    try {
      const mod = (await import('imapflow')) as unknown as {
        ImapFlow: new (opts: Record<string, unknown>) => ImapFlowLike
      }
      ImapFlowCtor = mod.ImapFlow
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      if (/Cannot find module|imapflow/.test(m)) {
        throw new Error('未安装 imapflow:请执行 npm i imapflow')
      }
      throw err instanceof Error ? err : new Error(m)
    }

    const mailbox = String(ctx.config.mailbox ?? 'INBOX').trim() || 'INBOX'
    const pollSeconds = Math.max(15, Number(ctx.config.pollIntervalSec ?? 60) || 60)
    const client = new ImapFlowCtor({
      host: String(ctx.config.imapHost),
      port: Number(ctx.config.imapPort ?? 993),
      secure: Number(ctx.config.imapPort ?? 993) === 993,
      auth: { user: String(ctx.config.username), pass: password },
      logger: false,
    })
    // batch97: 跨代守卫 — 模块 import/客户端构造期间 disconnect/新 connect
    // 已递增代数时,不得把旧客户端登记进 this.imap 覆盖新连接。
    if (gen !== this.connGeneration || this.stopped) {
      void client.logout().catch(() => {})
      return
    }
    this.imap = client
    // batch92: 运行期断线检测 — 原 error 只打日志、无 close 监听,
    // imapflow 断线后 usable=false,poll/idle 静默空转,UI 恒 connected。
    const onDown = (reason: string) => {
      if (this.stopped || this.imap !== client) return
      log('warn', 'email', `imap down: ${reason}`)
      this.handleImapDown(ctx, client, reason)
    }
    client.on('error', (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      log('warn', 'email', `imap error: ${msg}`)
      onDown(msg)
    })
    client.on('close', () => onDown('connection closed'))
    await client.connect()
    // batch97: 握手在途期间换代 — 只有引用仍是己方才清理,不得抹新连接。
    if (gen !== this.connGeneration || this.stopped) {
      if (this.imap === client) this.imap = null
      void client.logout().catch(() => {})
      return
    }
    const opened = await client.mailboxOpen(mailbox)
    // batch79: 记录 uidNext 基线 — 标记失败时 fetchNew 用它拦历史 UID。
    this.baselineUidNext =
      typeof opened.uidNext === 'number' && Number.isFinite(opened.uidNext)
        ? opened.uidNext
        : undefined

    // 初始:只标记已有 UID,不回放历史邮件,避免启动风暴
    await this.markExistingUids(client)
    const preferIdle = ctx.config.preferIdle !== false

    if (preferIdle) {
      this.inboundMode = 'idle'
      void this.runIdleLoop(ctx, client, mailbox)
    } else {
      this.inboundMode = 'poll'
      this.startPoll(ctx, client, pollSeconds)
    }
  }

  // batch92: 断线收尾 — 清引用/停表/停 idle,上报 error 让 UI 感知,再退避重建。
  private handleImapDown(ctx: ChannelRuntimeContext, client: ImapFlowLike, reason: string): void {
    this.imap = null
    this.idleAbort = true
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    // UID/基线仅单会话有意义(同 disconnect 口径),重建后重新标记。
    this.seenUids.clear()
    this.baselineUidNext = undefined
    void client.logout().catch(() => {})
    this.status = 'error'
    this.detail = `IMAP 连接断开(${reason}),正在自动重连…`
    ctx.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
    this.scheduleReconnect(ctx)
  }

  // batch92: 指数退避重建入站连接(SMTP 出站无长连接,不受影响)。
  private scheduleReconnect(ctx: ChannelRuntimeContext): void {
    if (this.stopped || this.gaveUp || this.reconnecting) return
    if (this.reconnectAttempts >= EmailChannelAdapter.MAX_RECONNECT_ATTEMPTS) {
      this.gaveUp = true
      this.status = 'error'
      this.detail = 'IMAP 多次重连失败,已停止自动重试;请检查网络/授权码后重新启用渠道。'
      ctx.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
      log('warn', 'email', 'reconnect gave up')
      return
    }
    this.reconnecting = true
    const attempt = ++this.reconnectAttempts
    const delay = this.reconnectDelayMs(attempt)
    // batch97: 代数守卫 — disconnect/重新 connect 都递增代数。旧协程在
    // 退避/重建在途期间跨代后,迟到结果不得覆盖新连接状态/抹新计数/
    // 续退避建双连接(batch92 声明的 connGeneration 此前从未消费)。
    const gen = this.connGeneration
    const stale = () => gen !== this.connGeneration
    log('info', 'email', `reconnect attempt ${attempt} in ${delay}ms`)
    void (async () => {
      try {
        await new Promise<void>((resolve) => {
          this.reconnectWake = resolve
          this.reconnectTimer = setTimeout(resolve, delay)
        })
        this.reconnectTimer = null
        this.reconnectWake = null
        if (this.stopped || stale()) return
        this.idleAbort = false
        await this.startImapInbound(ctx, this.password, gen)
        if (this.stopped || stale()) {
          // 重建在途时 disconnect/换代: 代数已失配 ⇒ this.imap 绝不可能
          // 是己方(要么 null 要么新代连接),己方客户端由 startImapInbound
          // 内部守卫自行收尾,此处不得触碰 this.imap。
          return
        }
        this.reconnectAttempts = 0
        this.status = 'connected'
        this.connectedAt = Date.now()
        this.detail =
          this.inboundMode === 'idle'
            ? 'SMTP + IMAP IDLE 双向已就绪(断线后已自动恢复)'
            : 'SMTP + IMAP 轮询收信已就绪(断线后已自动恢复)'
        ctx.bridge.onStatus({
          status: 'connected',
          connectedAt: this.connectedAt,
          detail: this.detail,
          degraded: this.inboundMode !== 'idle',
        })
        log('info', 'email', `reconnected mode=${this.inboundMode}`)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        log('warn', 'email', `reconnect failed: ${msg}`)
        // 跨代失败: 己方半建连接由 startImapInbound 内部守卫收尾,
        // 此处不得触碰 this.imap(可能已是新代连接)。
        if (!this.stopped && !stale()) {
          this.status = 'error'
          this.detail = `IMAP 重连失败(${msg}),稍后重试…`
          ctx.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
        }
      } finally {
        // 跨代旧协程不得复位新代数的 reconnecting/续退避(会建双连接)
        if (!stale()) {
          this.reconnecting = false
          if (!this.stopped && !this.gaveUp) this.scheduleReconnect(ctx)
        }
      }
    })()
  }

  // 测试可覆写缩短退避;生产 5s 起步指数封顶 60s(与 wecom 同口径)。
  private reconnectDelayMs(attempt: number): number {
    return Math.min(5000 * 2 ** (attempt - 1), 60_000)
  }

  private async markExistingUids(client: ImapFlowLike): Promise<void> {
    try {
      for await (const msg of client.fetch('1:*', { uid: true })) {
        this.seenUids.add(msg.uid)
      }
    } catch {
      // 空邮箱或服务器不支持范围时忽略
    }
  }

  private startPoll(ctx: ChannelRuntimeContext, client: ImapFlowLike, pollSeconds: number): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    const tick = () => {
      void this.fetchNew(ctx, client).catch((err) => {
        log('warn', 'email', `poll fetch failed: ${err instanceof Error ? err.message : err}`)
      })
    }
    tick()
    this.pollTimer = setInterval(tick, pollSeconds * 1000)
  }

  private async runIdleLoop(
    ctx: ChannelRuntimeContext,
    client: ImapFlowLike,
    _mailbox: string,
  ): Promise<void> {
    const pollSeconds = Math.max(15, Number(ctx.config.pollIntervalSec ?? 60) || 60)
    while (!this.idleAbort && this.imap === client) {
      try {
        await this.fetchNew(ctx, client)
        // imapflow idle() 阻塞至有更新或超时;结束后再循环
        await Promise.race([
          client.idle(),
          new Promise<void>((resolve) => setTimeout(resolve, Math.min(pollSeconds, 25) * 1000)),
        ])
      } catch (err) {
        // batch59: 停止/客户端被替换后 idle() 因 logout reject —
        // 不守卫会 startPoll 复活已清的定时器且向 UI 假报 connected。
        if (this.idleAbort || this.imap !== client) return
        const msg = err instanceof Error ? err.message : String(err)
        // batch92: 客户端已死(usable=false)时降级轮询只会空转 —
        // 走断线重建;仍可用的纯 IDLE 故障才降级轮询。
        if (!client.usable) {
          this.handleImapDown(ctx, client, msg)
          return
        }
        log('warn', 'email', `IDLE failed, fallback poll: ${msg}`)
        this.inboundMode = 'poll'
        this.detail = `SMTP 就绪;IMAP IDLE 不可用已降级轮询(${msg})`
        ctx.bridge.onStatus({
          status: 'connected',
          connectedAt: this.connectedAt,
          detail: this.detail,
          degraded: true,
          lastMessageAt: this.lastMessageAt,
        })
        this.startPoll(ctx, client, pollSeconds)
        return
      }
    }
  }

  private async fetchNew(ctx: ChannelRuntimeContext, client: ImapFlowLike): Promise<void> {
    // 防呆: 不可用 或 已被替换,任一成立即跳过 —
    // 原 && 逻辑让死客户端(仍是当前 imap)继续 fetch 抛错风暴。
    if (!client.usable || this.imap !== client) return
    for await (const msg of client.fetch('1:*', {
      uid: true,
      envelope: true,
      source: true,
    })) {
      if (this.seenUids.has(msg.uid)) continue
      // batch79: 初始标记失败时 seenUids 为空,低于 uidNext 基线的都是历史邮件,
      // 不得当新信投递(否则全量回放+自动回信骚扰)。基线之上的是连接后新到信。
      if (this.baselineUidNext !== undefined && msg.uid < this.baselineUidNext) continue
      // batch59: 投递成功才标记已见 — 原先标记后投递,onMessage 抛错
      // 即永久丢信(下轮被 skip)。失败保持未标记,下轮重投。
      const from = msg.envelope?.from?.[0]
      const fromAddr = from?.address || 'unknown@mail'
      const subject = msg.envelope?.subject || '(无主题)'
      // batch76: latin1 保字节 — 原 toString('utf8') 把 GBK 等 8-bit 正文的
      // 非法序列不可逆变 U+FFFD,mime-text 无 CTE 分支拿不到原字节无法转码。
      // latin1 逐字节映射保留原始字节,由 mime-text 按 charset 正确转码。
      const raw = msg.source ? msg.source.toString('latin1') : ''
      const body = extractPlainBody(raw)
      const text = `主题: ${subject}\n\n${body}`.trim()
      const inbound: InboundMessage = {
        channel: this.id,
        // batch79: 兜底 id 去掉 Date.now() — 掺时间戳使无 Message-ID 邮件
        // 每次重投 id 不同,下游 dedup-cache 失效同信处理两次。会话内 UID 稳定。
        providerMessageId: msg.envelope?.messageId || `email:uid:${msg.uid}`,
        chat: { id: fromAddr, type: 'p2p' },
        sender: { id: fromAddr, name: from?.name },
        text,
        attachments: [],
        receivedAt: Date.now(),
        raw: { uid: msg.uid, subject },
      }
      this.lastMessageAt = Date.now()
      ctx.bridge.onMessage(inbound)
      this.seenUids.add(msg.uid)
      ctx.bridge.onStatus({
        status: 'connected',
        connectedAt: this.connectedAt,
        lastMessageAt: this.lastMessageAt,
        detail: this.detail,
        degraded: this.inboundMode !== 'idle',
      })
      try {
        await client.messageFlagsAdd(msg.uid, ['\\Seen'])
      } catch {
        // 只读邮箱可忽略
      }
    }
  }

  async disconnect(): Promise<void> {
    // batch92: 停止重连守护 — 代数递增使在途重建收尾,唤醒退避挂起
    // (batch80 同型: 只清 timer 不唤醒会让 reconnecting 永真)。
    this.stopped = true
    this.connGeneration++
    this.gaveUp = false
    this.reconnectAttempts = 0
    // batch97: 跨代旧协程不再复位 reconnecting(守卫),停用须同步复位,
    // 否则标志残留 true 挡住下次 connect 后新断线的 scheduleReconnect。
    this.reconnecting = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.reconnectWake?.()
    this.reconnectWake = null
    this.idleAbort = true
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    const imap = this.imap
    this.imap = null
    if (imap) {
      try {
        await imap.logout()
      } catch {
        // ignore
      }
    }
    this.ctx = null
    this.password = ''
    this.status = 'disabled'
    this.detail = undefined
    // batch59: UID 仅在单个邮箱会话内有意义 — 不清空则换账号重连后
    // 同 UID 的新邮件被当"已见"跳过(静默丢信)。
    this.seenUids.clear()
    // batch79: 基线同属单会话,换账号重连须重置,避免旧基线误拦新邮箱来信。
    this.baselineUidNext = undefined
  }

  getStatus() {
    return {
      status: this.status,
      detail: this.detail,
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAt,
      degraded: this.status === 'connected' && this.inboundMode !== 'idle',
    }
  }

  async sendReply(msg: InboundMessage, content: OutboundContent): Promise<{ messageId?: string }> {
    const subject = `Re: ${extractSubjectFromInbound(msg.text)}`
    return this.push({ chatId: msg.sender.id || msg.chat.id }, content, subject)
  }

  async push(
    target: PushTarget,
    content: OutboundContent,
    subject = '教育顾问通知',
  ): Promise<{ messageId?: string }> {
    const ctx = this.ctx
    if (!ctx) throw new Error('邮件未连接')
    const to = target.chatId || target.senderId
    if (!to?.includes('@')) {
      throw new Error('邮件推送目标须为邮箱地址(chatId)')
    }
    const nodemailer = (await import('nodemailer')) as unknown as {
      createTransport: (opts: Record<string, unknown>) => {
        sendMail: (opts: Record<string, unknown>) => Promise<{ messageId?: string }>
      }
    }
    const password = ((await ctx.getSecret('password')) ?? '').trim()
    const transporter = nodemailer.createTransport({
      host: String(ctx.config.smtpHost),
      port: Number(ctx.config.smtpPort ?? 465),
      secure: Number(ctx.config.smtpPort ?? 465) === 465,
      auth: { user: String(ctx.config.username), pass: password },
    })
    const info = await transporter.sendMail({
      from: String(ctx.config.username),
      to,
      subject,
      text: content.text,
    })
    return { messageId: info.messageId }
  }
}

function extractPlainBody(raw: string): string {
  // batch52: 委托 MIME 解码模块 — 原实现不解析 multipart/base64/QP,
  // 中文邮件(几乎必编码)正文全是乱码,助手对编码原文推理。
  return extractMimeText(raw)
}

function extractSubjectFromInbound(text: string): string {
  const m = /^主题:\s*(.+)$/m.exec(text)
  return (m?.[1] || '教育顾问').slice(0, 120)
}

export function createEmailAdapter(): ChannelAdapter {
  return new EmailChannelAdapter()
}

export { EMAIL_MANIFEST_ID, emailManifest }
