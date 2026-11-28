// =============================================================
// adapters/xiaoyi — 华为小艺云 A2A dual-WS client
// Port from QwenPaw xiaoyi/ (primary+backup, heartbeat, AK/SK headers)
// =============================================================

import { randomUUID } from 'node:crypto'
import type {
  ChannelConfigValidation,
  ChannelRunStatus,
  InboundMessage,
  OutboundContent,
  PushTarget,
  ReplySession,
} from '@shared/types'
import { log } from '../../../../utils/logger'
import { LruMap } from '../../runtime/lru-map'
import type { ChannelAdapter, ChannelRuntimeContext } from '../../types'
import { type AclPolicy, checkAcl, policyFromConfig } from '../_shared/acl'
import { outboundText } from '../_shared/bot-http'
import { HealthTracker } from '../_shared/health'
import { createBackoffState, nextBackoffDelay, resetBackoff } from '../_shared/reconnect'
import { resolveXiaoyiEndpoints, XiaoyiConnection, type XiaoyiEndpoint } from './connection'
import {
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_DELAYS_MS,
  TEXT_CHUNK_LIMIT,
  XIAOYI_SESSION_CACHE_MAX,
} from './constants'
import { XIAOYI_MANIFEST_ID, xiaoyiManifest } from './manifest'

function chunkText(text: string, limit = TEXT_CHUNK_LIMIT): string[] {
  if (text.length <= limit) return [text]
  const out: string[] = []
  for (let i = 0; i < text.length; i += limit) out.push(text.slice(i, i + limit))
  return out
}

export class XiaoyiChannelAdapter implements ChannelAdapter {
  readonly id = XIAOYI_MANIFEST_ID
  readonly manifest = xiaoyiManifest
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private ctx: ChannelRuntimeContext | null = null
  private ak = ''
  private sk = ''
  private agentId = ''
  private primary: XiaoyiConnection | null = null
  private backup: XiaoyiConnection | null = null
  private stopping = false
  private backoff = createBackoffState({
    delaysMs: RECONNECT_DELAYS_MS,
    maxAttempts: MAX_RECONNECT_ATTEMPTS,
  })
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  // batch202: 两张会话表走上限 LRU —— 原无上限 Map,长期运行 + 大量不同会话时只增不减
  private sessionServer = new LruMap<string>(XIAOYI_SESSION_CACHE_MAX)
  private sessionTask = new LruMap<string>(XIAOYI_SESSION_CACHE_MAX)
  private acl: AclPolicy = { dm: 'open', group: 'open', allowFrom: [] }
  private health = new HealthTracker()

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    if (!String(ctx.config.accessKey ?? '').trim()) {
      return { ok: false, message: 'Access Key 未填写', field: 'accessKey' }
    }
    if (!((await ctx.getSecret('secretKey')) ?? '').trim()) {
      return { ok: false, message: 'Secret Key 未配置', field: 'secretKey' }
    }
    if (!String(ctx.config.agentId ?? '').trim()) {
      return { ok: false, message: 'Agent ID 未填写', field: 'agentId' }
    }
    return { ok: true }
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    this.ctx = ctx
    this.stopping = false
    this.acl = policyFromConfig(ctx.config, {
      onInvalid: (field, value) =>
        log(
          'warn',
          'xiaoyi',
          `${field} 配置值无效(${JSON.stringify(value)}),已按最严(不响应)处理;可选 open | allowlist | deny`,
        ),
    })
    this.ak = String(ctx.config.accessKey ?? '').trim()
    this.sk = ((await ctx.getSecret('secretKey')) ?? '').trim()
    this.agentId = String(ctx.config.agentId ?? '').trim()
    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'
    this.health.status = 'connecting'

    const ok = await this.startConnections()
    // batch200: 连接在途时教师已断开 —— 不是「连不上」,不报 error、不抛,
    // 状态保持 disabled(否则界面在已断开的渠道上闪一下红色错误)。
    if (this.stopping) {
      this.status = 'disabled'
      this.detail = undefined
      return
    }
    if (!ok) {
      const msg =
        '小艺 A2A 链路均未连上。请检查 AK/SK/agentId 与网络;若填写了备份地址,IP 直连的备份链路会跳过 TLS 证书校验。'
      this.status = 'error'
      this.detail = msg
      this.health.setError(msg)
      ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
      throw new Error(msg)
    }
    resetBackoff(this.backoff)
    this.status = 'connected'
    this.detail = this.connectionDetail()
    this.health.markConnected(this.detail)
    ctx.bridge.onStatus({
      status: 'connected',
      connectedAt: this.health.connectedAt,
      detail: this.detail,
    })
    log('info', 'xiaoyi', this.detail)
  }

  private connectionDetail(): string {
    const links: string[] = []
    links.push(this.primary?.connected ? 'primary✓' : 'primary✗')
    if (this.backup) links.push(this.backup.connected ? 'backup✓' : 'backup✗')
    return `A2A WS ${links.join(' ')}, agent=${this.agentId}`
  }

  private async startConnections(): Promise<boolean> {
    // batch200: 要建哪些链路由 resolveXiaoyiEndpoints 单点决定(备份链路需显式配置)
    const endpoints = resolveXiaoyiEndpoints(this.ctx?.config ?? {})

    await this.primary?.disconnect()
    await this.backup?.disconnect()
    this.primary = null
    this.backup = null
    // 等旧链路收尾期间可能已被 disconnect()
    if (this.stopping) return false

    const logFn = (level: 'info' | 'warn' | 'error', msg: string) =>
      log(level === 'warn' ? 'warn' : level === 'error' ? 'error' : 'info', 'xiaoyi', msg)

    const make = (ep: XiaoyiEndpoint) =>
      new XiaoyiConnection({
        serverName: ep.serverName,
        wsUrl: ep.wsUrl,
        tlsVerifyOff: ep.tlsVerifyOff,
        ak: this.ak,
        sk: this.sk,
        agentId: this.agentId,
        onMessage: (m, s) => this.handleIncoming(m, s),
        onDisconnect: (s) => this.handleDisconnect(s),
        log: logFn,
      })
    const primary = endpoints[0]
    // resolveXiaoyiEndpoints 保证至少有主链路;这里的判断只为类型收窄
    if (!primary) return false
    this.primary = make(primary)
    this.backup = endpoints[1] ? make(endpoints[1]) : null

    const results = await Promise.all(
      [this.primary, this.backup]
        .filter((c): c is XiaoyiConnection => c !== null)
        .map((c) => c.connect()),
    )
    if (this.stopping) return false
    return results.some(Boolean)
  }

  private handleDisconnect(serverName: string): void {
    if (this.stopping) return
    log('warn', 'xiaoyi', `disconnected: ${serverName}`)
    for (const [sid, srv] of [...this.sessionServer.entries()]) {
      if (srv === serverName) this.sessionServer.delete(sid)
    }
    const c1 = this.primary?.connected
    const c2 = this.backup?.connected
    if (!c1 && !c2) {
      this.status = 'connecting'
      this.detail = '双链路断开,重连中…'
      this.ctx?.bridge.onStatus({
        status: 'connecting',
        detail: this.detail,
        reconnectAttempt: this.backoff.attempts + 1,
      })
      this.scheduleReconnect()
    } else {
      this.detail = this.connectionDetail()
      this.ctx?.bridge.onStatus({
        status: 'connected',
        connectedAt: this.health.connectedAt,
        detail: this.detail,
        degraded: true,
      })
    }
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) return
    const delay = nextBackoffDelay(this.backoff)
    if (delay == null) {
      this.status = 'error'
      this.detail = '小艺重连次数耗尽'
      this.health.setError(this.detail)
      this.ctx?.bridge.onStatus({ status: 'error', detail: this.detail, lastErrorAt: Date.now() })
      return
    }
    this.health.reconnectAttempt = this.backoff.attempts
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.startConnections().then((ok) => {
        if (ok) {
          resetBackoff(this.backoff)
          this.status = 'connected'
          this.detail = this.connectionDetail()
          this.health.markConnected(this.detail)
          this.ctx?.bridge.onStatus({
            status: 'connected',
            connectedAt: this.health.connectedAt,
            detail: this.detail,
          })
        } else {
          this.scheduleReconnect()
        }
      })
    }, delay)
  }

  private handleIncoming(message: Record<string, unknown>, serverName: string): void {
    if (this.stopping || !this.ctx) return
    this.health.inc('inbound_frames')

    if (message.agentId && String(message.agentId) !== this.agentId) {
      log('warn', 'xiaoyi', `agentId mismatch ${message.agentId}`)
      return
    }

    const params = (message.params as Record<string, unknown> | undefined) ?? {}
    const sessionId = String(params.sessionId ?? message.sessionId ?? '')
    if (sessionId) this.sessionServer.set(sessionId, serverName)

    const method = String(message.method ?? message.action ?? '')
    if (method === 'clearContext' || method === 'clear') {
      void this.sendClearResponse(String(message.id ?? ''), sessionId)
      if (sessionId) this.sessionTask.delete(sessionId)
      return
    }
    if (method === 'tasks/cancel') {
      void this.sendCancelResponse(String(message.id ?? ''), sessionId)
      return
    }
    if (method !== 'message/stream') return

    const taskId = String(params.id ?? message.id ?? '')
    if (sessionId && taskId) this.sessionTask.set(sessionId, taskId)

    const msg = (params.message as Record<string, unknown> | undefined) ?? {}
    const parts = Array.isArray(msg.parts) ? (msg.parts as Array<Record<string, unknown>>) : []
    const texts: string[] = []
    for (const part of parts) {
      if (part.kind === 'text' && typeof part.text === 'string') texts.push(part.text)
    }
    const text = texts.join(' ').trim()
    if (!text || !sessionId) return

    const acl = checkAcl(this.acl, { chatType: 'p2p', senderId: sessionId, chatId: sessionId })
    if (acl.decision !== 'allow') {
      this.health.inc(`acl_${acl.decision}`)
      return
    }

    const inbound: InboundMessage = {
      channel: this.id,
      providerMessageId: String(message.id ?? taskId ?? randomUUID()),
      chat: { id: sessionId, type: 'p2p' },
      sender: { id: sessionId },
      text,
      attachments: [],
      receivedAt: Date.now(),
      raw: message,
    }
    this.health.lastMessageAt = Date.now()
    this.health.inc('inbound')
    this.ctx.bridge.onMessage(inbound)
    this.ctx.bridge.onStatus({
      status: 'connected',
      connectedAt: this.health.connectedAt,
      lastMessageAt: this.health.lastMessageAt,
      detail: this.detail,
    })
  }

  private sendToSession(sessionId: string, msg: Record<string, unknown>): boolean {
    const target = this.sessionServer.get(sessionId) ?? 'primary'
    if (target === 'backup') {
      if (this.backup?.sendJson(msg)) return true
      if (this.primary?.sendJson(msg)) return true
    } else {
      if (this.primary?.sendJson(msg)) return true
      if (this.backup?.sendJson(msg)) return true
    }
    return false
  }

  private buildAgentResponse(
    sessionId: string,
    taskId: string,
    jsonRpc: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      msgType: 'agent_response',
      agentId: this.agentId,
      sessionId,
      taskId,
      msgDetail: JSON.stringify(jsonRpc),
    }
  }

  private sendClearResponse(requestId: string, sessionId: string): void {
    const msg = this.buildAgentResponse(sessionId, requestId, {
      jsonrpc: '2.0',
      id: requestId,
      result: { status: { state: 'cleared' } },
    })
    this.sendToSession(sessionId, msg)
  }

  private sendCancelResponse(requestId: string, sessionId: string): void {
    const msg = this.buildAgentResponse(sessionId, requestId, {
      jsonrpc: '2.0',
      id: requestId,
      result: { id: requestId, status: { state: 'canceled' } },
    })
    this.sendToSession(sessionId, msg)
  }

  private sendChunk(
    sessionId: string,
    taskId: string,
    messageId: string,
    text: string,
    append: boolean,
    final: boolean,
  ): boolean {
    const artifact = {
      artifactId: messageId,
      name: 'response',
      parts: [{ kind: 'text', text }],
    }
    const jsonRpc = {
      jsonrpc: '2.0',
      id: taskId,
      result: {
        id: taskId,
        status: { state: final ? 'completed' : 'working' },
        artifact,
        append,
        lastChunk: final,
      },
    }
    return this.sendToSession(sessionId, this.buildAgentResponse(sessionId, taskId, jsonRpc))
  }

  async disconnect(): Promise<void> {
    this.stopping = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    await this.primary?.disconnect()
    await this.backup?.disconnect()
    this.primary = null
    this.backup = null
    this.ctx = null
    this.status = 'disabled'
    this.detail = undefined
    this.health.reset()
  }

  getStatus() {
    return {
      status: this.status,
      detail: this.detail,
      connectedAt: this.health.connectedAt,
      lastMessageAt: this.health.lastMessageAt,
      lastErrorAt: this.health.lastErrorAt,
      reconnectAttempt: this.health.reconnectAttempt,
    }
  }

  getAccessPolicy() {
    return {
      dm: this.acl.dm === 'allowlist' ? ('allowlist' as const) : ('open' as const),
      group: this.acl.group === 'allowlist' ? ('allowlist' as const) : ('open' as const),
      allowFrom: this.acl.allowFrom,
      requireMention: Boolean(this.acl.requireMention),
    }
  }

  getHealthDiagnostics() {
    return this.health.snapshot()
  }

  /** 任一条链路(primary / backup)已连上 */
  private get isReady(): boolean {
    return Boolean(this.primary?.connected || this.backup?.connected)
  }

  /**
   * 跨渠道出站契约(outbound-contract-all-adapters):未连接必须 reject,
   * 且先于内容解析 —— 空文本也不得返回成功值假送达。
   */
  private assertConnected(): void {
    if (!this.isReady) throw new Error('小艺未连接,无法发送')
  }

  async sendReply(msg: InboundMessage, content: OutboundContent): Promise<{ messageId?: string }> {
    this.assertConnected()
    const text = outboundText(content)
    if (!text.trim()) return {}
    const sessionId = msg.chat.id
    const taskId = this.sessionTask.get(sessionId)
    if (!taskId) throw new Error(`小艺无 task_id: session=${sessionId}`)
    const messageId = randomUUID()
    const chunks = chunkText(text)
    for (const [i, chunk] of chunks.entries()) {
      const final = i === chunks.length - 1
      const ok = this.sendChunk(sessionId, taskId, messageId, chunk, i > 0, final)
      if (!ok) throw new Error('小艺发送失败: 无可用 WS')
      this.health.inc('outbound')
    }
    // Final close artifact (A2A expects completed state)
    this.sendChunk(sessionId, taskId, messageId, '', true, true)
    return { messageId }
  }

  async push(_target: PushTarget, _content: OutboundContent): Promise<{ messageId?: string }> {
    throw new Error('小艺 A2A 不支持无会话主动推送(需既有 session/task)')
  }

  async createReplySession(msg: InboundMessage, placeholderText: string): Promise<ReplySession> {
    this.assertConnected()
    const sessionId = msg.chat.id
    const taskId = this.sessionTask.get(sessionId)
    if (!taskId) throw new Error(`小艺无 task_id: session=${sessionId}`)
    const messageId = randomUUID()
    let closed = false
    // batch202: 占位发不出去就拒绝 —— 流水线据此回落到 sendText 兜底,而不是带着
    // 一个"什么都发不出"的会话跑完整轮 Agent(终稿/错误提示全部静默丢)。
    if (placeholderText) {
      if (!this.sendChunk(sessionId, taskId, messageId, placeholderText, false, false)) {
        throw new Error('小艺发送失败: 无可用 WS(占位未发出)')
      }
    }
    return {
      update: async (fullText: string) => {
        if (closed) return
        // 流式中间帧丢失不致命:终稿会带全文重发
        this.sendChunk(sessionId, taskId, messageId, fullText, false, false)
      },
      finalize: async (finalText: string) => {
        if (closed) return
        if (!this.sendChunk(sessionId, taskId, messageId, finalText, false, true)) {
          // 不闩闭:流水线 catch 里会再调 fail() 尝试送达错误提示
          throw new Error('小艺发送失败: 无可用 WS(终稿未送达)')
        }
        closed = true
      },
      fail: async (errorText: string) => {
        if (closed) return
        closed = true
        const ok = this.sendChunk(sessionId, taskId, messageId, errorText, false, true)
        if (!ok) throw new Error('小艺发送失败: 无可用 WS(错误提示未送达)')
      },
    }
  }
}

export function createXiaoyiAdapter(): ChannelAdapter {
  return new XiaoyiChannelAdapter()
}

export { generateAuthHeaders, generateSignature } from './auth'
export { XIAOYI_MANIFEST_ID, xiaoyiManifest }
