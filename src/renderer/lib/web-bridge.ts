// =============================================================
// 浏览器 WebUI — WS/WSS 传输,组装与 Electron 相同的 window.api
// 令牌来自 ?k= 或 sessionStorage;两处都没有时凭网关种的 Cookie 连(batch247)
// 首次连接保持原语义;成功连接后断线自动指数退避重连。
// 断线与恢复经 ea:host-connection 通报给界面(host-connection.ts);
// 手机回到前台或网络恢复时不等退避计时,立刻重连。
// =============================================================

import { encodeIpcArgs } from '@shared/ipc-args'
import { type IpcEventScope, type IpcInvokeOptions, setIpcRuntime } from '@shared/ipc-runtime'
import { announceHostConnection } from './host-connection'
import {
  createRemoteTransport,
  getRemotePageContext,
  isControlledDownloadPath,
  navigateToRemoteResume,
  type RemoteCloseReason,
  type RemoteTransport,
  readRemoteBrowserSession,
  remoteBasePath,
  type SocketLikeTransport,
} from './remote-transport'
import {
  getWebUiClientId,
  setHostGeneration,
  setWebUiCapabilities,
  setWebUiRuntime,
} from './runtime-env'

interface RpcResult {
  id?: string
  type?: string
  channel?: string
  data?: unknown
  message?: string
  code?: string
  capability?: string
  recoverAction?: string
}

class HostRpcError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly capability?: string,
    readonly recoverAction?: string,
  ) {
    super(message)
    this.name = 'HostRpcError'
  }
}

interface PendingInvoke {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  replay?: IdempotentReplay
}

interface IdempotentReplay {
  frame: string
}

const INITIAL_RECONNECT_DELAY_MS = 500
const MAX_RECONNECT_DELAY_MS = 30_000
/** 回到前台后敲一下连接,这么久没有任何回音就当它断了 */
const STALE_PROBE_MS = 8_000

/**
 * 「立刻重连」的唤醒入口。页面级只装一次监听,转给最近一次连通的那个桥 ——
 * 手机浏览器把后台标签页的计时器冻住,回到前台时退避计时可能还剩二三十秒,
 * 没必要干等;网络从断到通(online 事件)同理。
 * 参数 probeStale:回到前台时顺便敲一下看起来还开着的连接(见 probeStaleSocket)。
 */
let wakeActiveBridge: ((probeStale: boolean) => void) | null = null
let wakeListenersInstalled = false
function installWakeListeners(): void {
  if (wakeListenersInstalled) return
  wakeListenersInstalled = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wakeActiveBridge?.(true)
  })
  window.addEventListener('online', () => wakeActiveBridge?.(false))
}

/**
 * 中继恢复页的地址。连接被中继关闭后手机跳到这里:凭「记住这台手机」的凭据自动重新建立会话
 * (device-offline / session-ended),或者先给人看一句话、等人点「重新连接」
 * (replaced / owner / key-revoked)。页面本身由中继提供,见 server/internal/relay/web/resume.js。
 */
export function remoteResumeUrl(deviceId: string, reason: RemoteCloseReason | 'ended'): string {
  const mapped = reason === 'session-ended' ? 'ended' : reason
  return `/resume?deviceId=${encodeURIComponent(deviceId)}&reason=${mapped}`
}

function readToken(): string {
  const params = new URLSearchParams(window.location.search)
  const fromQuery = params.get('k')
  if (fromQuery) {
    try {
      sessionStorage.setItem('ea-webui-k', fromQuery)
      params.delete('k')
      const next = `${window.location.pathname}${params.toString() ? `?${params}` : ''}${window.location.hash}`
      window.history.replaceState(null, '', next)
    } catch {
      /* sessionStorage 可能不可用 */
    }
    return fromQuery
  }
  try {
    return sessionStorage.getItem('ea-webui-k') || ''
  } catch {
    return ''
  }
}

function readClientId(): string {
  return getWebUiClientId()
}

function triggerDownload(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const download = (value as { download?: { url?: unknown } }).download
  if (!download || typeof download.url !== 'string' || !download.url) return
  // Host 只返回同源受控下载端点；拒绝绝对 URL、跨源地址与脚本协议。
  let target: URL
  try {
    target = new URL(download.url, window.location.origin)
  } catch {
    return
  }
  if (
    target.origin !== window.location.origin ||
    (target.protocol !== 'http:' && target.protocol !== 'https:')
  ) {
    return
  }
  if (!isControlledDownloadPath(target.pathname)) return
  target.pathname = remoteBasePath(target.pathname)
  const anchor = document.createElement('a')
  anchor.href = target.toString()
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

function invokeOptions(firstArg: unknown): IpcInvokeOptions | undefined {
  if (!firstArg || typeof firstArg !== 'object' || Array.isArray(firstArg)) return undefined
  const key = (firstArg as IpcInvokeOptions).idempotencyKey
  return typeof key === 'string' && key.length > 0 ? { idempotencyKey: key } : undefined
}

export function installWebBridge(): Promise<boolean> {
  const protocol = window.location.protocol
  const https = protocol === 'https:'
  const http = protocol === 'http:'
  if (!https && !http) {
    return Promise.resolve(false)
  }
  const token = readToken()
  const clientId = readClientId()
  // batch247:没有 token 也连。第一次用 ?k= 打开后网关种下 Cookie(ea_k),之后从书签 / 历史重访
  // 是没有 k 的:页面本身凭 Cookie 打得开,可桥以前见到没 token 就不连——应用起不来,还提示
  // 「确认地址里带有访问令牌」。网关的 WS 升级同样认 Cookie(浏览器握手时自己带上),连就是了;
  // 真没有 Cookie 时握手不过,走下面的 error / 超时照常拒装。
  // 内部 Host 与远程 WebUI 都从当前页面 origin 推导同源 WS；认证由浏览器 Cookie 携带。
  const remote = getRemotePageContext()
  const remoteSession = remote ? readRemoteBrowserSession() : null
  // 远程页没有有效 claim 时直接拒装,绝不能降级成本地 /ws 连接。
  if (remote && !remoteSession) return Promise.resolve(false)
  const wsUrl = remote
    ? `${https ? 'wss' : 'ws'}://${window.location.host}${remoteBasePath('/ws')}`
    : `${https ? 'wss' : 'ws'}://${window.location.host}/ws${token ? `?k=${encodeURIComponent(token)}` : ''}`

  return new Promise((resolve) => {
    let settled = false
    let firstConnectionFailed = false
    let socket: SocketLikeTransport | null = null
    let everOpened = false
    let reconnectTimer: number | null = null
    // 断线后、下一次连上之前为真:唤醒入口据此判断要不要插队
    let reconnecting = false
    let reconnectDelay = INITIAL_RECONNECT_DELAY_MS
    const pending = new Map<string, PendingInvoke>()
    // 断线时所有调用方都会立即收到 reject;仅显式幂等的帧保留到重连后重放。
    const replayQueue: IdempotentReplay[] = []
    const listeners = new Map<string, Set<(data: unknown) => void>>()
    const subscriptionScopes = new Map<string, { scope: IpcEventScope; count: number }>()
    let nextId = 1
    // 防呆: 连接关闭标志 — close 后新 invoke 不得入 pending 永久挂起
    // (ws.send 静默丢弃且不会再有 close 事件),立即 reject。
    let closed = false
    const timer = window.setTimeout(
      () => {
        if (!settled) {
          settled = true
          firstConnectionFailed = true
          resolve(false)
        }
      },
      remote ? 15_000 : 8000,
    )

    const rejectPending = (): void => {
      closed = true
      for (const waiter of pending.values()) {
        if (waiter.replay) replayQueue.push(waiter.replay)
        waiter.reject(new Error('WebUI connection closed'))
      }
      pending.clear()
    }

    const scheduleReconnect = (): void => {
      if (!everOpened || reconnectTimer !== null || socket) return
      if (remote && !readRemoteBrowserSession()) return
      reconnecting = true
      const delay = reconnectDelay
      reconnectDelay = Math.min(delay * 2, MAX_RECONNECT_DELAY_MS)
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null
        connect()
      }, delay)
    }

    /**
     * 回到前台时连接看着还开着,但可能早断了:手机休眠时基站 / 路由器会把空闲连接悄悄丢掉,
     * 不发 FIN,浏览器要等到自己发包失败才知道。主动敲一下 (ping),电脑端活着就会回 pong
     * (gateway.ts 收到 ping 回 pong);规定时间里一点消息都没有,就关掉它走重连。
     */
    let staleProbeTimer: number | null = null
    const probeStaleSocket = (): void => {
      const ws = socket
      if (!ws || staleProbeTimer !== null || ws.readyState !== 1) return
      try {
        ws.send(JSON.stringify({ type: 'ping', at: Date.now() }))
      } catch {
        return
      }
      staleProbeTimer = window.setTimeout(() => {
        staleProbeTimer = null
        if (socket === ws) ws.close()
      }, STALE_PROBE_MS)
    }
    const clearStaleProbe = (): void => {
      if (staleProbeTimer === null) return
      window.clearTimeout(staleProbeTimer)
      staleProbeTimer = null
    }

    /** 回到前台 / 网络恢复:正在等退避计时就取消计时马上连。没网时不取消,让计时照常走。 */
    const reconnectNow = (probeStale = false): void => {
      if (navigator.onLine === false) return
      if (!reconnecting) {
        if (probeStale) probeStaleSocket()
        return
      }
      if (reconnectTimer === null) {
        // 没有计时:多半是远程页正在探会话。探测可能挂在坏掉的网络上,打断它直接连。
        if (!probing) return
        probeController?.abort()
      } else {
        window.clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      connect()
    }

    let resumeRequested = false
    let probing = false
    let probeController: AbortController | null = null
    /**
     * 连接被中继关闭:跳到中继的恢复页。那条会话已经不在了,留在应用里只会看到一串「连接已关闭」;
     * 恢复页会自动重新建立会话(电脑离线 / 会话失效),或者先说明原因、等人点「重新连接」。
     */
    const goToResume = (reason: RemoteCloseReason | 'ended'): void => {
      if (!remote || resumeRequested) return
      resumeRequested = true
      closed = true
      if (!settled) {
        settled = true
        firstConnectionFailed = true
        clearTimeout(timer)
        resolve(false)
      }
      navigateToRemoteResume(remoteResumeUrl(remote.deviceId, reason))
    }
    /**
     * 重连时握手都没成功:浏览器看不到 HTTP 状态码(只给 1006)。带会话 Cookie 探一下应用页,
     * 分清是手机没网还是会话没了——网络错误照常退避重连;401 说明会话已失效,交给恢复页。
     */
    const probeRemoteSession = async (): Promise<void> => {
      if (probing) return
      probing = true
      reconnecting = true
      const controller = new AbortController()
      probeController = controller
      try {
        const response = await fetch(remoteBasePath('/'), {
          method: 'HEAD',
          cache: 'no-store',
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (response.status === 401) {
          goToResume('ended')
          return
        }
      } catch {
        /* 手机没网,或中继不通:照常重连 */
      } finally {
        probing = false
        probeController = null
      }
      scheduleReconnect()
    }

    const sendSubscription = (
      socket: SocketLikeTransport,
      channel: string,
      scope: IpcEventScope,
    ): void => {
      if (socket.readyState !== 1) return
      socket.send(JSON.stringify({ type: 'subscribe', channel, ...scope }))
    }

    const flushSubscriptions = (socket: SocketLikeTransport): void => {
      for (const [key, entry] of subscriptionScopes) {
        if (entry.count > 0) sendSubscription(socket, key.split('\n')[0], entry.scope)
      }
    }

    const runtime = {
      invoke(channel: string, ...args: unknown[]): Promise<unknown> {
        const id = String(nextId++)
        const options = invokeOptions(args[0])
        const rpcArgs = options ? args.slice(1) : args
        const frame = JSON.stringify({
          id,
          type: 'invoke',
          channel,
          clientId,
          ...encodeIpcArgs(rpcArgs),
          ...(options ? { idempotencyKey: options.idempotencyKey } : {}),
        })
        return new Promise((res, rej) => {
          // 防呆: 连接已关闭 → 立即拒绝,不入 pending 挂起。
          if (closed || !socket || socket.readyState !== 1) {
            rej(new Error('WebUI connection closed'))
            return
          }
          pending.set(id, {
            resolve: res,
            reject: rej,
            replay: options && !channel.startsWith('privacy:') ? { frame } : undefined,
          })
          try {
            socket.send(frame)
          } catch (error) {
            pending.delete(id)
            rej(error instanceof Error ? error : new Error('WebUI invoke failed'))
          }
        })
      },
      on(
        channel: string,
        listener: (data: unknown) => void,
        scope: IpcEventScope = {},
      ): () => void {
        let set = listeners.get(channel)
        if (!set) {
          set = new Set()
          listeners.set(channel, set)
        }
        set.add(listener)
        const key = `${channel}\n${JSON.stringify(scope)}`
        const subscription = subscriptionScopes.get(key)
        if (subscription) subscription.count += 1
        else {
          subscriptionScopes.set(key, { scope, count: 1 })
          if (socket) sendSubscription(socket, channel, scope)
        }
        return () => {
          set?.delete(listener)
          const current = subscriptionScopes.get(key)
          if (!current) return
          current.count -= 1
          if (current.count > 0) return
          subscriptionScopes.delete(key)
          if (
            ![...listeners.values()].some((items) => items.size > 0) ||
            !listeners.get(channel)?.size
          ) {
            socket?.send(JSON.stringify({ type: 'unsubscribe', channel }))
          }
        }
      },
      send(channel: string, ...args: unknown[]): void {
        // 普通发送永不跨连接重放;断线期间直接丢弃,与旧 WebSocket.send 行为一致。
        if (closed || !socket || socket.readyState !== 1) return
        socket.send(JSON.stringify({ type: 'send', channel, clientId, ...encodeIpcArgs(args) }))
      },
    }

    const connect = (): void => {
      const currentSession = remote ? readRemoteBrowserSession() : null
      // terminal/revoke 后不得复用旧 session 自动重连抢回。
      if (remote && !currentSession) {
        // 会话已经不在了:交给恢复页(能凭「记住的手机」恢复就恢复,否则提示重新扫码)。
        goToResume('ended')
        return
      }
      closed = false
      reconnecting = false
      const ws: SocketLikeTransport = currentSession
        ? createRemoteTransport(currentSession)
        : new WebSocket(wsUrl)
      socket = ws
      let opened = false

      ws.addEventListener('open', () => {
        // 首次握手超时/失败后迟到的 open 不得改变拒装结果。
        if (firstConnectionFailed) return
        opened = true
        clearTimeout(timer)
        const reconnected = everOpened
        everOpened = true
        reconnectDelay = INITIAL_RECONNECT_DELAY_MS
        closed = false
        reconnecting = false
        setWebUiRuntime(true)
        // 重连后重新安装 runtime;监听器与退订函数继续使用同一份映射。
        setIpcRuntime({ ...runtime })
        flushSubscriptions(ws)
        resolve(true)
        announceHostConnection('online')
        if (reconnected) window.dispatchEvent(new CustomEvent('ea:host-reconnected'))
        // 连通过一次才有「重连」可言:从现在起,回到前台 / 网络恢复可以叫它立刻重连
        wakeActiveBridge = reconnectNow
        installWakeListeners()
        clearStaleProbe()
        const replays = replayQueue.splice(0)
        for (const replay of replays) {
          // 重放没有原始调用方等待结果:调用方已在断线时收到明确 reject。
          // 保留相同 id/key,由服务端幂等去重;响应仅作释放,不自动重发普通写入。
          try {
            ws.send(replay.frame)
          } catch {
            /* 下一次 close 会处理后续重连 */
          }
        }
      })

      ws.addEventListener('message', (ev) => {
        // 电脑端还有回音 (任何消息都算):连接是活的
        clearStaleProbe()
        let msg: RpcResult
        try {
          msg = JSON.parse(String(ev.data)) as RpcResult
        } catch {
          return
        }
        if (msg.type === 'ping') {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong', at: Date.now() }))
          return
        }
        if (msg.type === 'pong') return
        if (msg.type === 'hello') {
          const hello = msg as RpcResult & { capabilities?: unknown; generation?: unknown }
          if (Array.isArray(hello.capabilities)) {
            setWebUiCapabilities(
              hello.capabilities.filter((item): item is string => typeof item === 'string'),
            )
          }
          if (typeof hello.generation === 'number') setHostGeneration(hello.generation)
          return
        }
        if (msg.type === 'snapshot') {
          const snapshot = msg as RpcResult & { capabilities?: unknown; generation?: unknown }
          if (Array.isArray(snapshot.capabilities)) {
            setWebUiCapabilities(
              snapshot.capabilities.filter((item): item is string => typeof item === 'string'),
            )
          }
          if (typeof snapshot.generation === 'number') setHostGeneration(snapshot.generation)
          window.dispatchEvent(
            new CustomEvent('ea:host-snapshot', { detail: { generation: snapshot.generation } }),
          )
          return
        }
        if (msg.type === 'event' && msg.channel) {
          const set = listeners.get(msg.channel)
          if (set) {
            for (const cb of set) cb(msg.data)
          }
          return
        }
        if (!msg.id) return
        const waiter = pending.get(msg.id)
        if (!waiter) return
        pending.delete(msg.id)
        if (msg.type === 'error') {
          waiter.reject(
            new HostRpcError(
              msg.message || 'WebUI RPC error',
              msg.code,
              msg.capability,
              msg.recoverAction,
            ),
          )
        } else {
          triggerDownload(msg.data)
          waiter.resolve(msg.data)
        }
      })

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true
          firstConnectionFailed = true
          clearTimeout(timer)
          resolve(false)
        }
      })
      ws.addEventListener('close', () => {
        // 忽略已被新连接替换的旧 socket 事件,避免旧 close 拒绝新请求。
        if (socket !== ws) return
        clearStaleProbe()
        rejectPending()
        socket = null
        const reason = (ws as RemoteTransport).closeReason
        if (remote && reason) {
          goToResume(reason)
          return
        }
        // 首次连接就失败的不算「断线」:那是拒装,由启动页去说
        if (everOpened) announceHostConnection('reconnecting')
        if (remote && !opened && everOpened) void probeRemoteSession()
        else scheduleReconnect()
      })
    }

    try {
      connect()
    } catch {
      settled = true
      firstConnectionFailed = true
      clearTimeout(timer)
      resolve(false)
    }
  })
}
