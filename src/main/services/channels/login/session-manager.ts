// =============================================================
// channels/login/session-manager — 扫码登录会话状态机
// begin → poll → confirmed(写 settings/keystore) | expired | error | cancel
// =============================================================

import { randomUUID } from 'node:crypto'
import { log } from '../../../utils/logger'
import { keystoreService } from '../../keystore-service'
import { settingsService } from '../../settings-service'
import { QQ_MANIFEST_ID } from '../adapters/qq/constants'
import { beginQqQrBind, pollQqQrBind } from '../adapters/qq/onboard'
import { WEIXIN_DEFAULT_BASE_URL, WEIXIN_MANIFEST_ID } from '../adapters/weixin/constants'
import { normalizeQrStatus } from '../adapters/weixin/headers'
import { ILinkClient } from '../adapters/weixin/ilink-client'
import type { ChannelLoginBeginResult, ChannelLoginPollResult, ChannelLoginStatus } from './types'

interface SessionBase {
  loginId: string
  channelId: string
  createdAt: number
  expiresAt: number
  status: ChannelLoginStatus
  detail?: string
  cancelled?: boolean
}

interface WeixinSession extends SessionBase {
  channelId: typeof WEIXIN_MANIFEST_ID
  qrcode: string
  qrContent: string
  client: ILinkClient
}

interface QqSession extends SessionBase {
  channelId: typeof QQ_MANIFEST_ID
  pollToken: string
  qrContent: string
}

type LoginSession = WeixinSession | QqSession

const SESSION_TTL_MS = 5 * 60 * 1000

/** batch102: QQ 轮询瞬时错误判定 — 网络抖动/HTTP 5xx/网关超时不废码 */
function isTransientQqPollError(msg: string | undefined): boolean {
  if (!msg) return false
  return /fetch failed|abort|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network|HTTP 5\d\d/i.test(
    msg,
  )
}

class ChannelLoginSessionManager {
  private sessions = new Map<string, LoginSession>()

  async begin(channelId: string): Promise<ChannelLoginBeginResult> {
    this.gc()
    if (channelId === WEIXIN_MANIFEST_ID) return this.beginWeixin()
    if (channelId === QQ_MANIFEST_ID) return this.beginQq()
    throw new Error(`渠道 ${channelId} 不支持扫码登录`)
  }

  async poll(loginId: string): Promise<ChannelLoginPollResult> {
    const session = this.sessions.get(loginId)
    if (!session) return { status: 'expired', detail: '登录会话不存在或已过期' }
    if (session.cancelled) return { status: 'cancelled' }
    // batch102: 终态短路先于 TTL — confirmed 后凭据已落库渠道已启用,
    // 对话框滞留/补轮询超 5 分钟不得覆写 expired 误报"请重新扫码"。
    if (
      session.status === 'confirmed' ||
      session.status === 'error' ||
      session.status === 'expired'
    ) {
      return this.toPollResult(session)
    }
    if (Date.now() > session.expiresAt) {
      session.status = 'expired'
      return { status: 'expired', detail: '二维码已过期,请重新扫码' }
    }

    if (session.channelId === WEIXIN_MANIFEST_ID) {
      await this.pollWeixin(session)
    } else if (session.channelId === QQ_MANIFEST_ID) {
      await this.pollQq(session)
    }
    return this.toPollResult(session)
  }

  cancel(loginId: string): { ok: boolean } {
    const session = this.sessions.get(loginId)
    if (!session) return { ok: true }
    session.cancelled = true
    session.status = 'cancelled'
    this.sessions.delete(loginId)
    return { ok: true }
  }

  private async beginWeixin(): Promise<ChannelLoginBeginResult> {
    const client = new ILinkClient({ baseUrl: WEIXIN_DEFAULT_BASE_URL })
    const qr = await client.getBotQrcode()
    const loginId = randomUUID()
    const expiresAt = Date.now() + SESSION_TTL_MS
    const session: WeixinSession = {
      loginId,
      channelId: WEIXIN_MANIFEST_ID,
      createdAt: Date.now(),
      expiresAt,
      status: 'pending',
      qrcode: qr.qrcode,
      qrContent: qr.scanUrl,
      client,
    }
    this.sessions.set(loginId, session)
    return { loginId, channelId: WEIXIN_MANIFEST_ID, qrContent: qr.scanUrl, expiresAt }
  }

  private async beginQq(): Promise<ChannelLoginBeginResult> {
    const { scanUrl, pollToken } = await beginQqQrBind()
    const loginId = randomUUID()
    const expiresAt = Date.now() + SESSION_TTL_MS
    const session: QqSession = {
      loginId,
      channelId: QQ_MANIFEST_ID,
      createdAt: Date.now(),
      expiresAt,
      status: 'pending',
      pollToken,
      qrContent: scanUrl,
    }
    this.sessions.set(loginId, session)
    return { loginId, channelId: QQ_MANIFEST_ID, qrContent: scanUrl, expiresAt }
  }

  private async pollWeixin(session: WeixinSession): Promise<void> {
    try {
      const result = await session.client.getQrcodeStatus(session.qrcode)
      // 防呆: 长轮询 await 期间用户可能已 cancel(删会话),返回后复查 —
      // 已取消不得写凭据/启用渠道(否则取消后仍悄悄绑定)。
      if (session.cancelled) return
      const st = normalizeQrStatus(result.status)
      if (st === 'confirmed') {
        const token = result.botToken
        if (!token) {
          session.status = 'error'
          session.detail = '扫码确认但未返回 bot_token'
          return
        }
        const baseUrl = (result.baseUrl || WEIXIN_DEFAULT_BASE_URL).replace(/\/$/, '')
        keystoreService.setSecret('weixin-bot-token', token)
        settingsService.update('channels.weixin.baseUrl', baseUrl)
        settingsService.update('channels.weixin.botToken', '')
        settingsService.update('channels.weixin.enabled', true)
        session.status = 'confirmed'
        session.detail = '微信已绑定'
        log('info', 'channels-login', 'weixin QR confirmed, token saved to keystore')
        return
      }
      if (st === 'expired') {
        session.status = 'expired'
        session.detail = '二维码已过期'
        return
      }
      if (st === 'scanned') {
        session.status = 'scanned'
        session.detail = '已扫码,请在手机上确认'
        return
      }
      if (st === 'error') {
        session.status = 'error'
        session.detail = `未知状态: ${result.status}`
        return
      }
      session.status = 'pending'
    } catch (err) {
      // 长超时属正常,保持 pending
      const msg = err instanceof Error ? err.message : String(err)
      if (/abort|timeout|TimeoutError|AbortError/i.test(msg)) return
      session.status = 'error'
      session.detail = msg
    }
  }

  private async pollQq(session: QqSession): Promise<void> {
    try {
      const result = await pollQqQrBind(session.pollToken)
      // 防呆: 长轮询 await 期间用户可能已 cancel,返回后复查 —
      // 已取消不得写凭据/启用渠道。
      if (session.cancelled) return
      if (result.status === 'confirmed') {
        const { appId, clientSecret } = result.credentials
        keystoreService.setSecret('qq-client-secret', clientSecret)
        settingsService.update('channels.qq.appId', appId)
        settingsService.update('channels.qq.clientSecret', '')
        settingsService.update('channels.qq.enabled', true)
        session.status = 'confirmed'
        session.detail = `QQ 已绑定 AppID ${appId}`
        log('info', 'channels-login', `qq QR confirmed, appId=${appId}`)
        return
      }
      // batch102: 瞬时服务端错误(HTTP 5xx/网关超时)不废码 — 保持 pending
      // 续轮询;真错误(无效会话/解密失败/业务拒绝)仍进终态。
      if (result.status === 'error' && isTransientQqPollError(result.message)) {
        session.status = 'pending'
        return
      }
      session.status = result.status
      if (result.status === 'error') session.detail = result.message
      if (result.status === 'expired') session.detail = '二维码已过期'
      if (result.status === 'scanned') session.detail = '已扫码,请在手机上确认'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // batch102: 网络抖动(fetch failed/ECONNRESET/abort/timeout)保持
      // pending — 原一律 error 终态,一次抖动永久废码须重扫(weixin 同口径)。
      if (isTransientQqPollError(msg)) {
        session.status = 'pending'
        return
      }
      session.status = 'error'
      session.detail = msg
    }
  }

  private toPollResult(session: LoginSession): ChannelLoginPollResult {
    const bound =
      session.status === 'confirmed'
        ? session.channelId === QQ_MANIFEST_ID
          ? { appId: String(settingsService.getSettings().channels?.qq?.appId ?? '') }
          : { baseUrl: String(settingsService.getSettings().channels?.weixin?.baseUrl ?? '') }
        : undefined
    return { status: session.status, detail: session.detail, bound }
  }

  private gc(): void {
    const now = Date.now()
    for (const [id, s] of this.sessions) {
      // batch136: confirmed 终态跳过 TTL 清理 — batch102 让 confirmed 短路
      // TTL(凭据已落库渠道已启用),gc 按 expiresAt+60s 删会把确认绑定 6 分钟
      // 后的会话清掉,再 poll 误报 expired"请重新扫码"。
      if (s.status === 'confirmed') continue
      if (now > s.expiresAt + 60_000 || s.cancelled) this.sessions.delete(id)
    }
  }
}

export const channelLoginSessions = new ChannelLoginSessionManager()
