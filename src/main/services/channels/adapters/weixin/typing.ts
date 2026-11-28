// =============================================================
// adapters/weixin/typing — getconfig typing_ticket + sendTyping 刷新(QwenPaw parity)
// =============================================================
// 生命周期(batch201):
//   - 代数:clear()(渠道 stop/disconnect)之后,在途的 getconfig 续体不再起刷新循环
//     —— 否则会在已断开的连接上继续发请求(关停与在途启动交叉,batch178/179/181 同型);
//   - ticket 缓存走 LruMap 有上限(原无上限 Map);
//   - 单次 typing 有最长持续时长:回复会话若因任何原因没有收尾(消息被丢弃等),
//     刷新循环也不会常驻。
// 调用方契约:入站即 start;回复会话收尾、sendText 路径发送完毕、渠道停止时都要停。

import { log } from '../../../../utils/logger'
import { LruMap } from '../../runtime/lru-map'
import type { ILinkClient } from './ilink-client'

const TICKET_TTL_MS = 24 * 60 * 60 * 1000

/** typing 刷新间隔 */
export const TYPING_REFRESH_MS = 5_000

/** ticket 缓存上限(按用户) */
export const TYPING_TICKET_CACHE_MAX = 256

/** 单次 typing 的最长持续时长(10 分钟,与飞书流式卡片硬窗口同档) */
export const TYPING_MAX_DURATION_MS = 10 * 60 * 1000

type TicketEntry = { ticket: string; fetchedAt: number }

export type TypingStopFn = (sendCancel?: boolean) => void

const noopStop: TypingStopFn = () => {}

/**
 * Per-user typing ticket cache + refresh loop.
 * Start on inbound; stop on reply finalize/fail/sendText done/disconnect.
 */
export class WeixinTypingManager {
  private tickets = new LruMap<TicketEntry>(TYPING_TICKET_CACHE_MAX)
  private stops = new Map<string, TypingStopFn>()
  /** 代数:clear() 递增;在途的 start 据此判断自己是否已作废 */
  private generation = 0

  /** ticket 缓存条数(诊断/测试) */
  get ticketCacheSize(): number {
    return this.tickets.size
  }

  /** 正在刷新 typing 的用户数(诊断/测试) */
  get activeCount(): number {
    return this.stops.size
  }

  clear(): void {
    this.generation++
    for (const [uid, stop] of [...this.stops.entries()]) {
      try {
        stop(false)
      } catch {
        /* ignore */
      }
      this.stops.delete(uid)
    }
    this.tickets.clear()
  }

  stopForUser(userId: string, sendCancel = true): void {
    const stop = this.stops.get(userId)
    if (stop) {
      this.stops.delete(userId)
      try {
        stop(sendCancel)
      } catch {
        /* ignore */
      }
    }
  }

  async start(client: ILinkClient, userId: string, contextToken: string): Promise<TypingStopFn> {
    this.stopForUser(userId, false)
    const gen = this.generation
    const ticket = await this.getTicket(client, userId, contextToken)
    if (!ticket) {
      return noopStop
    }
    // 取 ticket 期间渠道已被 stop/disconnect:不再起循环
    if (gen !== this.generation) {
      return noopStop
    }

    let stopped = false
    let timer: ReturnType<typeof setInterval> | null = null
    let maxTimer: ReturnType<typeof setTimeout> | null = null

    const refresh = (): void => {
      if (stopped) return
      void client.sendTyping(userId, ticket, 1).catch((err: unknown) => {
        log('debug', 'weixin', `sendTyping refresh failed: ${String(err)}`)
      })
    }

    const stop: TypingStopFn = (sendCancel = true) => {
      if (stopped) return
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
      if (maxTimer) clearTimeout(maxTimer)
      maxTimer = null
      // 只摘掉属于自己的登记(同用户可能已被新一轮 start 替换)
      if (this.stops.get(userId) === stop) this.stops.delete(userId)
      if (sendCancel) {
        void client.sendTyping(userId, ticket, 2).catch(() => {})
      }
    }

    refresh()
    timer = setInterval(refresh, TYPING_REFRESH_MS)
    // 最长持续:到时自动停(不发 cancel 也停刷),防止丢会话时常驻
    maxTimer = setTimeout(() => stop(false), TYPING_MAX_DURATION_MS)

    this.stops.set(userId, stop)
    return stop
  }

  private async getTicket(
    client: ILinkClient,
    userId: string,
    contextToken: string,
  ): Promise<string | null> {
    const cached = this.tickets.get(userId)
    if (cached && Date.now() - cached.fetchedAt < TICKET_TTL_MS) {
      return cached.ticket
    }
    try {
      const resp = await client.getConfig(userId, contextToken)
      const ret = Number(resp.ret ?? 0)
      const ticket = String(
        (resp as { typing_ticket?: unknown }).typing_ticket ??
          (resp as { typingTicket?: unknown }).typingTicket ??
          '',
      ).trim()
      if (ret !== 0 || !ticket) {
        log('debug', 'weixin', `getconfig no typing_ticket ret=${ret}`)
        return null
      }
      this.tickets.set(userId, { ticket, fetchedAt: Date.now() })
      return ticket
    } catch (err) {
      log('debug', 'weixin', `getconfig failed: ${String(err)}`)
      return null
    }
  }
}
