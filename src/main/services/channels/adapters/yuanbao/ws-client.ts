// =============================================================
// yuanbao/ws-client — binary protobuf WS (AuthBind / Ping / Push)
// =============================================================
// 生命周期(batch200,与 wecom ws-client / 钉钉 stream-client 同口径):
//   - 连接代数:每次 openOnce 自增并记下自己的代数,stop() 也自增;各 await 之后
//     复查,代数失配的续体一律作废 —— 关掉之后才连上 = 僵尸连接 + 心跳复活;
//   - 「打开阶段」(握手 / 认证)可被 stop() 中断:等待立即落定,不再干等超时,
//     更不会让 connect() 永不返回(教师点「断开」后渠道永远卡在连接中);
//   - 任何收尾都走 _shared/ws-teardown:摘业务监听后保留一个 no-op error 汇,
//     关闭期迟到的 error 不再是 uncaughtException;
//   - 打开阶段任一步失败都先收尾本次套接字,不留无监听的死连接。
// =============================================================

import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { detachAndCloseWs } from '../_shared/ws-teardown'
import type { WsLike } from '../dingtalk/stream-client'
import type { YuanbaoTokenManager } from './auth'
import {
  buildAuthBindMsg,
  buildPingMsg,
  buildPushAck,
  type ConnHead,
  decodeAuthBindRsp,
  decodeConnMsg,
  decodeInboundMessage,
  decodeKickoutMsg,
  decodePingRsp,
  decodeSendRsp,
  type InboundYuanbaoMessage,
} from './codec'
import {
  AUTH_ALREADY_CODE,
  AUTH_FAILED_CODES,
  BIZ_CMD_SEND_C2C,
  BIZ_CMD_SEND_GROUP,
  CMD_AUTH_BIND,
  CMD_KICKOUT,
  CMD_PING,
  CMD_TYPE_PUSH,
  CMD_TYPE_RESPONSE,
  CONNECTION_TIMEOUT_MS,
  DEFAULT_WS_URL,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_THRESHOLD,
  MAX_HEARTBEAT_INTERVAL_MS,
  MAX_RECONNECT_ATTEMPTS,
  MIN_HEARTBEAT_INTERVAL_MS,
  MODULE_BIZ,
  NO_RECONNECT_CLOSE_CODES,
  RECONNECT_DELAYS_MS,
  SEND_TIMEOUT_MS,
} from './constants'

/** Binary-capable WS (ws package send accepts Buffer). */
export type BinaryWsLike = WsLike & {
  send(data: string | Buffer): void
  readyState?: number
}

export type YuanbaoWsFactory = (url: string) => BinaryWsLike

const WS_OPEN = 1

/** stop() 打断了在途的打开阶段 —— 不是错误,connect() 静默返回。 */
class OpenAborted extends Error {
  constructor() {
    super('连接已关闭')
  }
}

/** 把服务端下发的心跳间隔(秒)钳到定时器安全区间;非法值回落默认。 */
export function clampHeartbeatIntervalMs(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return HEARTBEAT_INTERVAL_MS
  const ms = seconds * 1000
  return Math.min(Math.max(MIN_HEARTBEAT_INTERVAL_MS, Math.trunc(ms)), MAX_HEARTBEAT_INTERVAL_MS)
}

export interface YuanbaoWsOptions {
  tokenManager: YuanbaoTokenManager
  wsUrl?: string
  routeEnv?: string
  onInbound: (msg: InboundYuanbaoMessage, head: ConnHead) => void
  onStatus?: (status: 'connecting' | 'connected' | 'error', detail?: string) => void
  wsFactory?: YuanbaoWsFactory
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void
}

export class YuanbaoWsClient extends EventEmitter {
  private ws: BinaryWsLike | null = null
  private stopped = false
  private connected = false
  private botId = ''
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private heartbeatMs = HEARTBEAT_INTERVAL_MS
  private heartbeatAck = true
  private heartbeatMisses = 0
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private noReconnect = false
  private connGeneration = 0
  private abortOpen: ((err: Error) => void) | null = null
  private readonly opts: YuanbaoWsOptions
  private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void

  constructor(opts: YuanbaoWsOptions) {
    super()
    this.opts = opts
    this.log = opts.log ?? (() => undefined)
  }

  get isConnected(): boolean {
    return this.connected
  }

  get isStopped(): boolean {
    return this.stopped
  }

  get currentBotId(): string {
    return this.botId
  }

  /** 当前采用的心跳间隔(诊断/测试用) */
  get heartbeatIntervalMs(): number {
    return this.heartbeatMs
  }

  async connect(): Promise<void> {
    this.stopped = false
    this.noReconnect = false
    // 手动连接是全新一轮:重连计数与残留定时器都从头算
    this.reconnectAttempts = 0
    this.clearTimers()
    this.opts.onStatus?.('connecting')
    await this.openOnce()
  }

  stop(): void {
    this.stopped = true
    // 先作废在途的打开阶段,再清定时器、收尾套接字
    this.connGeneration++
    this.abortOpen?.(new OpenAborted())
    this.abortOpen = null
    this.clearTimers()
    this.teardownWs()
  }

  sendRaw(buf: Buffer): boolean {
    const ws = this.ws
    if (!ws || !this.connected) return false
    if (ws.readyState != null && ws.readyState !== WS_OPEN) return false
    try {
      ws.send(buf)
      return true
    } catch (err) {
      this.log('error', `send failed: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }

  // ===========================================================
  // 内部
  // ===========================================================

  private createSocket(url: string): BinaryWsLike {
    if (this.opts.wsFactory) return this.opts.wsFactory(url)
    // 静态 import 而非运行时 require:只有 ESM 导入能被 vi.mock('ws') 替换,
    // 与其它长连接适配器一致(batch197)。
    return new WebSocket(url) as unknown as BinaryWsLike
  }

  private async openOnce(): Promise<void> {
    if (this.stopped) return
    this.teardownWs()
    const gen = ++this.connGeneration
    let tokenData: Awaited<ReturnType<YuanbaoTokenManager['getToken']>>
    try {
      tokenData = await this.opts.tokenManager.getToken()
    } catch (err) {
      throw new Error(`取元宝 token 失败: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (this.stopped || gen !== this.connGeneration) return
    this.botId = tokenData.botId
    const url = this.opts.wsUrl ?? DEFAULT_WS_URL
    const ws = this.createSocket(url)
    this.ws = ws

    try {
      await this.awaitSocketOpen(ws)
      if (gen !== this.connGeneration) return
      // 握手已过:此后直到收尾,socket 上始终有一个 error 监听(认证期也在内)
      ws.on('error', (err: Error) => {
        this.log('error', `ws error: ${err instanceof Error ? err.message : String(err)}`)
      })

      this.log('info', `WS connected, AuthBind bot=${this.botId}`)
      const authBinary = buildAuthBindMsg({
        bizId: 'ybBot',
        uid: this.botId,
        source: tokenData.source,
        token: tokenData.token,
        routeEnv: this.opts.routeEnv,
      })
      if (!authBinary) throw new Error('Failed to encode AuthBind')
      ws.send(authBinary)

      const authOk = await this.waitAuth(ws)
      if (gen !== this.connGeneration) return
      if (!authOk) throw new Error('AuthBind failed')
    } catch (err) {
      if (err instanceof OpenAborted) return
      // 打开阶段任一步失败:先收尾本次套接字(保留 error 汇),再把错误交给调用方
      if (this.ws === ws) this.teardownWs()
      throw err
    }

    this.connected = true
    this.reconnectAttempts = 0
    this.heartbeatAck = true
    this.heartbeatMisses = 0
    this.opts.onStatus?.('connected', `bot_id=${this.botId}`)
    this.log('info', `authenticated bot=${this.botId}`)

    ws.on('message', (data: Buffer | string) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as unknown as ArrayBuffer)
      this.handleBinary(buf)
    })
    ws.on('close', (code: number) => this.onClose(ws, typeof code === 'number' ? code : 0))

    this.startHeartbeat()
  }

  /** 等握手;open / error / 超时 / stop() 任一发生即落定,并摘掉自己的监听。 */
  private awaitSocketOpen(ws: BinaryWsLike): Promise<void> {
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
        () => finish(new Error('yuanbao WS open timeout')),
        CONNECTION_TIMEOUT_MS,
      )
      this.abortOpen = abort
      ws.on('open', onOpen)
      ws.on('error', onError)
    })
  }

  /** 发订阅帧后等认证结果;对端断开 / 超时 / stop() 都立即落定为 false。 */
  private waitAuth(ws: BinaryWsLike): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (ok: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        // 认证期 socket 上只有本函数挂的 message 监听(WsLike 未声明 off('message'))
        ws.removeAllListeners('message')
        ws.off('close', onClose)
        if (this.abortOpen === abort) this.abortOpen = null
        resolve(ok)
      }
      const onMsg = (data: Buffer | string): void => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as unknown as ArrayBuffer)
        const conn = decodeConnMsg(buf)
        if (!conn || conn.head.cmd !== CMD_AUTH_BIND) return
        const statusCode = conn.head.status ?? 0
        const rsp = conn.data.length ? decodeAuthBindRsp(conn.data) : {}
        const code = Number((rsp as { code?: number } | null)?.code ?? statusCode)
        if (code === 0 || code === AUTH_ALREADY_CODE) {
          finish(true)
          return
        }
        if (AUTH_FAILED_CODES.has(code)) {
          void this.opts.tokenManager.forceRefresh().catch(() => undefined)
        }
        this.log('error', `auth failed code=${code}`)
        finish(false)
      }
      const onClose = (): void => {
        this.log('warn', 'socket closed during AuthBind')
        finish(false)
      }
      const abort = (): void => finish(false)
      const timer = setTimeout(() => finish(false), SEND_TIMEOUT_MS)
      this.abortOpen = abort
      ws.on('message', onMsg)
      ws.on('close', onClose)
    })
  }

  private startHeartbeat(): void {
    this.clearHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      void this.tickHeartbeat()
    }, this.heartbeatMs)
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  private async tickHeartbeat(): Promise<void> {
    if (!this.connected || !this.ws) return
    if (!this.heartbeatAck) {
      this.heartbeatMisses += 1
      this.log('warn', `heartbeat miss ${this.heartbeatMisses}/${HEARTBEAT_TIMEOUT_THRESHOLD}`)
      if (this.heartbeatMisses >= HEARTBEAT_TIMEOUT_THRESHOLD) {
        this.log('error', 'heartbeat threshold — reconnect')
        this.teardownWs()
        this.scheduleReconnect()
        return
      }
    } else {
      this.heartbeatMisses = 0
    }
    this.heartbeatAck = false
    const ping = buildPingMsg()
    if (ping) this.sendRaw(ping)
  }

  /** 一律不抛:任何解码异常只记日志,连接保持 */
  private handleBinary(raw: Buffer): void {
    try {
      this.dispatchBinary(raw)
    } catch (err) {
      this.log('warn', `frame handling failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private dispatchBinary(raw: Buffer): void {
    const conn = decodeConnMsg(raw)
    if (!conn) {
      this.log('warn', 'failed to decode ConnMsg')
      return
    }
    const { head, data } = conn

    if (head.cmdType === CMD_TYPE_PUSH || head.needAck) {
      const ack = buildPushAck(head)
      if (ack) this.sendRaw(ack)
    }

    if (head.cmd === CMD_PING && head.cmdType === CMD_TYPE_RESPONSE) {
      this.heartbeatAck = true
      const rsp = data.length ? decodePingRsp(data) : null
      const intervalSec = Number((rsp as { heartInterval?: number } | null)?.heartInterval ?? 0)
      if (intervalSec > 0) {
        const next = clampHeartbeatIntervalMs(intervalSec)
        if (next !== this.heartbeatMs) {
          this.heartbeatMs = next
          this.startHeartbeat()
        }
      }
      return
    }

    if (head.cmd === CMD_KICKOUT) {
      const kick = data.length ? decodeKickoutMsg(data) : null
      this.log('error', `kickout ${JSON.stringify(kick)}`)
      this.noReconnect = true
      this.teardownWs()
      this.opts.onStatus?.('error', 'kicked by server')
      return
    }

    if (head.module === MODULE_BIZ && head.cmdType === CMD_TYPE_PUSH) {
      let inbound = decodeInboundMessage(data)
      if (!inbound && data.length) {
        inbound = this.decodeJsonFallback(data)
      }
      if (inbound) this.opts.onInbound(inbound, head)
      return
    }

    if (
      head.cmdType === CMD_TYPE_RESPONSE &&
      (head.cmd === BIZ_CMD_SEND_C2C || head.cmd === BIZ_CMD_SEND_GROUP)
    ) {
      const rsp = data.length ? decodeSendRsp(data) : null
      this.emit('sendRsp', head.msgId, rsp)
    }
  }

  /** 平台偶发以 JSON 文本下发同一结构(非 protobuf):尽量解析,失败按二进制处理。 */
  private decodeJsonFallback(data: Buffer): InboundYuanbaoMessage | null {
    try {
      const asJson = JSON.parse(data.toString('utf8')) as Record<string, unknown>
      if (!asJson.fromAccount && !asJson.from_account) return null
      const str = (v: unknown) => String(v ?? '')
      const num = (v: unknown) => Number(v ?? 0)
      const body = asJson.msgBody
      return {
        callback_command: str(asJson.callbackCommand),
        from_account: str(asJson.fromAccount ?? asJson.from_account),
        to_account: str(asJson.toAccount),
        sender_nickname: str(asJson.senderNickname),
        group_code: str(asJson.groupCode ?? asJson.group_code),
        group_name: str(asJson.groupName),
        msg_seq: num(asJson.msgSeq),
        msg_time: num(asJson.msgTime),
        msg_key: str(asJson.msgKey),
        msg_id: str(asJson.msgId ?? asJson.msg_id),
        msg_body: Array.isArray(body)
          ? (body as Array<{ msg_type: string; msg_content: Record<string, unknown> }>)
          : [],
        bot_owner_id: str(asJson.botOwnerId),
        claw_msg_type: num(asJson.clawMsgType),
      }
    } catch {
      return null
    }
  }

  private onClose(ws: BinaryWsLike, code: number): void {
    // 只处理当前连接的 close(已被换下的旧连接迟到事件不算)
    if (this.ws !== ws) return
    this.connected = false
    this.ws = null
    this.clearHeartbeat()
    this.log('info', `ws closed code=${code}`)
    if (this.stopped) return
    if (NO_RECONNECT_CLOSE_CODES.has(code) || this.noReconnect) {
      this.opts.onStatus?.('error', `non-retryable close ${code}`)
      return
    }
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer || this.noReconnect) return
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.opts.onStatus?.('error', 'max reconnect attempts')
      return
    }
    const idx = Math.min(this.reconnectAttempts, RECONNECT_DELAYS_MS.length - 1)
    const delay = RECONNECT_DELAYS_MS[idx] ?? 5_000
    this.reconnectAttempts += 1
    this.opts.onStatus?.('connecting', `reconnect in ${delay}ms (#${this.reconnectAttempts})`)
    const gen = this.connGeneration
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.stopped || gen !== this.connGeneration) return
      void this.openOnce().catch((err: unknown) => {
        if (err instanceof OpenAborted) return
        this.log('error', `reconnect failed: ${err instanceof Error ? err.message : String(err)}`)
        this.scheduleReconnect()
      })
    }, delay)
  }

  /** 摘业务监听 → 保留一个 no-op error 汇 → 关闭;引用与连接态一并清掉。 */
  private teardownWs(): void {
    this.clearHeartbeat()
    const ws = this.ws
    this.ws = null
    this.connected = false
    if (ws) detachAndCloseWs(ws, 1000, 'client-stop')
  }

  private clearTimers(): void {
    this.clearHeartbeat()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }
}

export type { WsFactory } from '../dingtalk/stream-client'
