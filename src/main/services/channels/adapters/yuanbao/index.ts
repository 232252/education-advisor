// =============================================================
// adapters/yuanbao — 腾讯元宝 Bot (sign-token + protobuf WS)
// Protocol port from QwenPaw yuanbao/ (Apache-2.0 study → TS rewrite)
// =============================================================

// =============================================================
import type {
  ChannelConfigValidation,
  ChannelFetchedAttachment,
  ChannelRunStatus,
  InboundAttachment,
  InboundMessage,
  OutboundContent,
  OutboundMediaRef,
  PushTarget,
} from '@shared/types'
import { errText } from '../../../../utils/err-text'
import { log } from '../../../../utils/logger'
import { formatBytes, writeAttachmentBytes } from '../../runtime/attachment-store'
import type { ChannelAdapter, ChannelRuntimeContext } from '../../types'
import { type AclPolicy, checkAcl, policyFromConfig } from '../_shared/acl'
import { outboundText } from '../_shared/bot-http'
import { HealthTracker } from '../_shared/health'
import {
  appendMediaFailureNote,
  assertFetchableOutboundUrl,
  describeMediaFailure,
  isHttpUrl,
} from '../_shared/outbound-media'
import { YuanbaoTokenManager } from './auth'
import {
  buildSendC2cMsg,
  buildSendGroupMsg,
  extractAttachmentsFromMsgBody,
  extractTextFromMsgBody,
  type InboundYuanbaoMessage,
  initYuanbaoProto,
} from './codec'
import {
  DEFAULT_API_DOMAIN,
  DEFAULT_WS_URL,
  TEXT_CHUNK_LIMIT,
  YUANBAO_MAX_ATTACHMENT_BYTES,
} from './constants'
import { YUANBAO_MANIFEST_ID, yuanbaoManifest } from './manifest'
import {
  buildFileMsgBody,
  buildImageMsgBody,
  downloadAndUploadMedia,
  type FetchLike,
  resolveDownloadUrl,
} from './media'
import { YuanbaoWsClient } from './ws-client'

function chunkText(text: string, limit = TEXT_CHUNK_LIMIT): string[] {
  if (text.length <= limit) return [text]
  const chunks: string[] = []
  for (let i = 0; i < text.length; i += limit) chunks.push(text.slice(i, i + limit))
  return chunks
}

export class YuanbaoChannelAdapter implements ChannelAdapter {
  readonly id = YUANBAO_MANIFEST_ID
  readonly manifest = yuanbaoManifest
  private status: ChannelRunStatus = 'disabled'
  private detail?: string
  private ctx: ChannelRuntimeContext | null = null
  private tokenManager: YuanbaoTokenManager | null = null
  private client: YuanbaoWsClient | null = null
  private acl: AclPolicy = { dm: 'open', group: 'open', allowFrom: [] }
  private health = new HealthTracker()
  private botId = ''
  private apiDomain = DEFAULT_API_DOMAIN
  private fetchImpl: FetchLike = (url, init) => fetch(url, init)

  async validateConfig(
    ctx: Pick<ChannelRuntimeContext, 'config' | 'getSecret'>,
  ): Promise<ChannelConfigValidation> {
    if (!String(ctx.config.appId ?? '').trim()) {
      return { ok: false, message: 'AppID 未填写', field: 'appId' }
    }
    if (!((await ctx.getSecret('appSecret')) ?? '').trim()) {
      return { ok: false, message: 'AppSecret 未配置', field: 'appSecret' }
    }
    return { ok: true }
  }

  async connect(ctx: ChannelRuntimeContext): Promise<void> {
    this.ctx = ctx
    this.acl = policyFromConfig(ctx.config, {
      onInvalid: (field, value) =>
        log(
          'warn',
          'yuanbao',
          `${field} 配置值无效(${JSON.stringify(value)}),已按最严(不响应)处理;可选 open | allowlist | deny`,
        ),
    })
    ctx.bridge.onStatus({ status: 'connecting' })
    this.status = 'connecting'
    this.health.status = 'connecting'

    const appKey = String(ctx.config.appId ?? '').trim()
    const appSecret = ((await ctx.getSecret('appSecret')) ?? '').trim()
    const apiDomain = String(ctx.config.apiDomain ?? DEFAULT_API_DOMAIN).replace(/\/$/, '')
    const routeEnv = String(ctx.config.routeEnv ?? '').trim() || undefined
    const wsUrl = String(ctx.config.wsUrl ?? DEFAULT_WS_URL).trim() || DEFAULT_WS_URL
    this.apiDomain = apiDomain || DEFAULT_API_DOMAIN

    initYuanbaoProto()
    // batch200: 未 disconnect 就再连(「保存即重连」等)先收掉上一轮的客户端与 token
    // 管理器 —— 原实现直接覆盖引用,旧长连接成了没人管的僵尸。
    this.client?.stop()
    this.tokenManager?.close()
    const tokenManager = new YuanbaoTokenManager(appKey, appSecret, apiDomain)
    const client = new YuanbaoWsClient({
      tokenManager,
      wsUrl,
      routeEnv,
      onInbound: (msg) => this.handleInbound(msg),
      onStatus: (s, detail) => {
        // 只接受当前这一轮客户端的状态(已被换下的旧客户端迟到回调不算)
        if (this.client !== client) return
        this.status = s
        this.detail = detail
        if (s === 'connected') {
          this.health.markConnected(detail)
          this.botId = client.currentBotId || this.botId
        } else if (s === 'error') {
          this.health.setError(detail ?? 'error')
        }
        ctx.bridge.onStatus({
          status: s,
          detail,
          connectedAt: this.health.connectedAt,
          lastErrorAt: this.health.lastErrorAt,
          reconnectAttempt: this.health.reconnectAttempt,
        })
      },
      log: (level, msg) =>
        log(level === 'warn' ? 'warn' : level === 'error' ? 'error' : 'info', 'yuanbao', msg),
    })
    this.tokenManager = tokenManager
    this.client = client

    try {
      await client.connect()
    } catch (err) {
      // 已被新一轮连接或 disconnect() 接管:错误归属旧协程,不上报
      if (this.client !== client) return
      const msg = err instanceof Error ? err.message : String(err)
      this.status = 'error'
      this.detail = msg
      this.health.setError(msg)
      client.stop()
      tokenManager.close()
      ctx.bridge.onStatus({ status: 'error', detail: msg, lastErrorAt: Date.now() })
      throw err
    }
    // batch200: 连接在途时教师已断开(客户端静默返回)—— 不得标成已连接
    if (this.client !== client || !client.isConnected) {
      if (this.client === client) this.status = 'disabled'
      return
    }
    this.botId = client.currentBotId
    this.status = 'connected'
    this.detail = `protobuf WS OK, bot_id=${this.botId}`
    this.health.markConnected(this.detail)
    ctx.bridge.onStatus({
      status: 'connected',
      connectedAt: this.health.connectedAt,
      detail: this.detail,
    })
    log('info', 'yuanbao', this.detail)
  }

  private handleInbound(native: InboundYuanbaoMessage): void {
    if (!this.ctx) return
    const text = extractTextFromMsgBody(native.msg_body)
    const media = extractAttachmentsFromMsgBody(native.msg_body)
    if (!text && media.length === 0) {
      this.health.inc('inbound_empty')
      return
    }
    const isGroup = Boolean(native.group_code) || native.claw_msg_type === 1
    const chatId = isGroup ? native.group_code : native.from_account
    const senderId = native.from_account
    const acl = checkAcl(this.acl, {
      chatType: isGroup ? 'group' : 'p2p',
      senderId,
      chatId,
    })
    if (acl.decision !== 'allow') {
      this.health.inc(`acl_${acl.decision}`)
      log('info', 'yuanbao', `ACL ${acl.decision}: ${acl.reason} sender=${senderId}`)
      return
    }

    // fileKey holds CDN URL (QQ/wecom pattern); fetchAttachment resolves + downloads
    const attachments: InboundAttachment[] = media.map((m) => ({
      kind: m.type,
      fileKey: m.url,
      fileName: m.name,
    }))

    const inbound: InboundMessage = {
      channel: this.id,
      providerMessageId: native.msg_id || native.msg_key || `${native.msg_seq}:${native.msg_time}`,
      chat: { id: chatId || senderId, type: isGroup ? 'group' : 'p2p' },
      sender: { id: senderId, name: native.sender_nickname || undefined },
      text: text || (media.length ? `[${media.map((m) => m.type).join(',')}]` : ''),
      attachments,
      receivedAt: Date.now(),
      raw: native,
    }
    this.health.lastMessageAt = Date.now()
    this.health.inc('inbound')
    if (media.length) this.health.inc('inbound_media')
    this.ctx.bridge.onMessage(inbound)
    this.ctx.bridge.onStatus({
      status: 'connected',
      connectedAt: this.health.connectedAt,
      lastMessageAt: this.health.lastMessageAt,
      detail: this.detail,
    })
  }

  async disconnect(): Promise<void> {
    this.client?.stop()
    this.client = null
    this.tokenManager?.close()
    this.tokenManager = null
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

  getStats() {
    return {
      processingCount: 0,
      pendingCount: 0,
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

  private sendMsgBody(
    toAccount: string,
    msgBody: Array<{ msg_type: string; msg_content: Record<string, unknown> }>,
    groupCode?: string,
  ): { messageId?: string } {
    if (!this.client?.isConnected) throw new Error('元宝未连接')
    const built = groupCode
      ? buildSendGroupMsg({ groupCode, msgBody, fromAccount: this.botId })
      : buildSendC2cMsg({ toAccount, msgBody, fromAccount: this.botId })
    if (!built) throw new Error('元宝消息编码失败')
    if (!this.client.sendRaw(built.raw)) throw new Error('元宝发送失败: WS 未就绪')
    this.health.inc('outbound')
    return { messageId: built.msgId }
  }

  private sendText(toAccount: string, text: string, groupCode?: string): { messageId?: string } {
    let lastId: string | undefined
    for (const chunk of chunkText(text)) {
      const body = [{ msg_type: 'TIMTextElem', msg_content: { text: chunk } }]
      const r = this.sendMsgBody(toAccount, body, groupCode)
      lastId = r.messageId
    }
    return { messageId: lastId }
  }

  private async sendMediaRef(
    toAccount: string,
    ref: OutboundMediaRef,
    groupCode?: string,
  ): Promise<{ messageId?: string }> {
    if (!this.tokenManager) throw new Error('元宝未连接')
    const authHeaders = await this.tokenManager.getAuthHeaders()
    try {
      const result = await downloadAndUploadMedia(
        ref.source,
        this.fetchImpl,
        this.apiDomain,
        authHeaders,
      )
      const asImage = ref.kind === 'image' || result.mimeType.startsWith('image/')
      const msgBody = asImage ? buildImageMsgBody(result) : buildFileMsgBody(result)
      const r = this.sendMsgBody(toAccount, msgBody, groupCode)
      this.health.inc('outbound_media')
      log('info', 'yuanbao', `sent media ${result.filename} → ${result.url.slice(0, 60)}`)
      return r
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log('error', 'yuanbao', `media upload/send failed: ${msg}`)
      this.health.inc('outbound_media_fail')
      if (ref.source.startsWith('http://') || ref.source.startsWith('https://')) {
        return this.sendText(toAccount, ref.source, groupCode)
      }
      throw err
    }
  }

  private async sendOutbound(
    toAccount: string,
    content: OutboundContent,
    groupCode?: string,
  ): Promise<{ messageId?: string }> {
    // 跨渠道出站契约(outbound-contract-all-adapters):未连接必须 reject,
    // 且先于内容解析 —— 空文本/空媒体也不得返回成功值假送达。
    if (!this.client?.isConnected) throw new Error('元宝未连接,无法发送')
    let lastId: string | undefined
    const text = outboundText(content)
    if (text.trim()) {
      lastId = this.sendText(toAccount, text, groupCode).messageId
    }
    // batch198: 单个附件失败(来源被守卫拒绝 / 超限 / 平台报错)不连坐 ——
    // 正文已先发出,失败的附件另发一条说明,不再让整条回复失败或静默丢掉。
    const failures: string[] = []
    for (const ref of content.media ?? []) {
      try {
        lastId = (await this.sendMediaRef(toAccount, ref, groupCode)).messageId ?? lastId
      } catch (err) {
        log('error', 'yuanbao', `media send failed: ${errText(err)}`)
        failures.push(describeMediaFailure(err))
      }
    }
    if (failures.length > 0) {
      this.sendText(toAccount, appendMediaFailureNote('', failures), groupCode)
    }
    return { messageId: lastId }
  }

  async sendReply(msg: InboundMessage, content: OutboundContent): Promise<{ messageId?: string }> {
    const groupCode = msg.chat.type === 'group' ? msg.chat.id : undefined
    const toAccount = msg.chat.type === 'group' ? msg.sender.id : msg.chat.id
    return this.sendOutbound(toAccount, content, groupCode)
  }

  async push(target: PushTarget, content: OutboundContent): Promise<{ messageId?: string }> {
    const asGroup = Boolean(target.senderId)
    const toAccount = asGroup ? (target.senderId ?? target.chatId) : target.chatId
    const groupCode = asGroup ? target.chatId : undefined
    return this.sendOutbound(toAccount, content, groupCode)
  }

  /**
   * 收附件:解析 CDN/resourceId 真实地址后下载,存进连接上下文给的渠道目录
   * (userData/channels/yuanbao/files,fileKey=URL 的 QQ 式约定)。
   *
   * batch199:
   * - 落盘走渠道通用件 writeAttachmentBytes —— 文件名清洗 + 目录边界校验 +
   *   时间戳/随机段防覆盖。原实现把入站 fileName 直接拼路径 writeFile,远端发送者
   *   可用 "..\\..\\x" 把内容写到任意位置;
   * - 附件地址同样来自入站消息,本机抓取前过公网校验(与本机抓取的出站媒体同口径);
   * - 大小上限双检:声明长度超限不读正文,无声明长度按实际字节兜底;
   * - 失败一律返回 { ok:false },不抛、不落半份文件。
   */
  async fetchAttachment(
    _msg: InboundMessage,
    att: InboundAttachment,
  ): Promise<ChannelFetchedAttachment> {
    try {
      const ctx = this.ctx
      if (!ctx) return { ok: false, error: '元宝未连接,无法接收附件' }
      const raw = String(att.fileKey ?? '').trim()
      if (!isHttpUrl(raw)) return { ok: false, error: '元宝附件 fileKey 不是 http(s) URL' }
      let url = raw
      if (this.tokenManager) {
        const headers = await this.tokenManager.getAuthHeaders()
        url = await resolveDownloadUrl(raw, this.fetchImpl, this.apiDomain, headers)
      }
      url = assertFetchableOutboundUrl(url)
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(60_000) })
      if (!res.ok) return { ok: false, error: `下载失败 HTTP ${res.status}` }
      const declared = Number(res.headers?.get?.('content-length') ?? 0)
      if (Number.isFinite(declared) && declared > YUANBAO_MAX_ATTACHMENT_BYTES) {
        return {
          ok: false,
          error: `附件过大: 声明 ${formatBytes(declared)},上限 ${formatBytes(YUANBAO_MAX_ATTACHMENT_BYTES)}`,
        }
      }
      const bytes = Buffer.from(await res.arrayBuffer())
      if (bytes.byteLength > YUANBAO_MAX_ATTACHMENT_BYTES) {
        return {
          ok: false,
          error: `附件过大: ${formatBytes(bytes.byteLength)},上限 ${formatBytes(YUANBAO_MAX_ATTACHMENT_BYTES)}`,
        }
      }
      const saved = await writeAttachmentBytes({
        bytes,
        fileName: att.fileName,
        kind: att.kind,
        dir: ctx.filesDir,
        logScope: 'yuanbao',
      })
      if (!saved.ok) return saved
      this.health.inc('fetch_attachment')
      return { ok: true, path: saved.saved.path, bytes: saved.saved.bytes }
    } catch (err) {
      return { ok: false, error: errText(err) }
    }
  }
}

export function createYuanbaoAdapter(): ChannelAdapter {
  return new YuanbaoChannelAdapter()
}

export { beijingTimestamp, computeSignature, generateNonce, YuanbaoTokenManager } from './auth'
export {
  buildAuthBindMsg,
  buildPingMsg,
  buildSendC2cMsg,
  decodeConnMsg,
  encodeConnMsg,
  extractAttachmentsFromMsgBody,
  extractTextFromMsgBody,
  initYuanbaoProto,
  resetCodecForTests,
} from './codec'
export {
  buildFileMsgBody,
  buildImageMsgBody,
  downloadAndUploadMedia,
  guessMime,
  parseImageSize,
  signCosRequest,
} from './media'
export { YUANBAO_MANIFEST_ID, yuanbaoManifest }
