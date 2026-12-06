import {
  createRemoteTransport,
  readRemoteBrowserSession,
} from '../../src/renderer/lib/remote-transport'

interface ProbeResult {
  status: 'PASS' | 'FAIL'
  /** 收到最后一条应答时的连接方式 */
  mode?: string
  /** 连接刚建立(open)时的连接方式:中继优先时应为 relay */
  openMode?: string
  /** 第一条应答到达时的连接方式 */
  firstReplyMode?: string
  /** 之后无感切换到的连接方式;没切换为 null */
  upgradedTo?: string | null
  /** 经历过的连接方式(按事件顺序) */
  modes?: string[]
  reply?: unknown
  error?: string
  href?: string
  /** open → 切换到 P2P 经历的毫秒数 */
  upgradeMs?: number | null
}

const w = window as Window & {
  __eaRemoteProbe?: ProbeResult
  __eaRemoteClosed?: boolean
  __eaRemoteTransport?: unknown
  /** 「保持连接」模式下:连接被关掉后置真 */
  __eaRemoteTransportClosed?: boolean
  /** 连接被关掉时中继给的原因;不是中继的明确关闭为 null */
  __eaRemoteCloseReason?: string | null
}
w.__eaRemoteClosed = false
const finish = (result: ProbeResult): void => {
  w.__eaRemoteProbe = result
}

// 「保持连接」:测完后不断开,留给后面「电脑端断开 / 钥匙作废」的场景观察关闭原因。
// 标记放在 sessionStorage:恢复页整页跳回应用之后还在。
const hold = sessionStorage.getItem('ea-probe-hold') === '1'

const session = readRemoteBrowserSession()
if (!session) {
  finish({ status: 'FAIL', error: 'missing remote browser session' })
} else {
  // 「没有 WebRTC」的场景由探针窗口的 User Agent 标记:配对页现在自动配对,
  // 来不及在跳转前往 sessionStorage 里塞开关。
  const forceRelay = navigator.userAgent.includes('ea-probe-force-relay')
  if (forceRelay) {
    Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true })
  }
  const transport = createRemoteTransport(session, { p2pTimeoutMs: forceRelay ? 50 : 9000 })
  w.__eaRemoteTransport = transport

  const modes: string[] = []
  let openedAt = 0
  let upgradedAt = 0
  let openMode: string | undefined
  let firstReplyMode: string | undefined
  const rpc = (id: string, text: string): void => {
    transport.send(
      JSON.stringify({
        id,
        type: 'invoke',
        channel: 'probe:echo',
        clientId: 'remote-probe-client',
        args: [text],
      }),
    )
  }
  window.addEventListener('ea:remote-transport', (event) => {
    const detail = (event as CustomEvent<{ mode?: string }>).detail
    if (!detail) return
    if (detail.mode === 'offline') w.__eaRemoteClosed = true
    if (typeof detail.mode === 'string' && detail.mode !== 'offline') modes.push(detail.mode)
    if (detail.mode === 'p2p' && !upgradedAt) {
      upgradedAt = Date.now()
      // 切换完成后再走一条 RPC:上行已经改走 DataChannel,且照常可用
      rpc('remote-probe-2', 'after-upgrade')
    }
  })

  const timeout = window.setTimeout(() => {
    finish({ status: 'FAIL', error: 'remote RPC timeout', mode: transport.mode, modes })
    transport.close()
  }, 20_000)

  transport.addEventListener('open', () => {
    openedAt = Date.now()
    openMode = transport.mode
    rpc('remote-probe-1', 'hello-remote')
  })
  transport.addEventListener('message', (event) => {
    try {
      const frame = JSON.parse(String(event.data)) as {
        id?: string
        type?: string
        data?: unknown
        message?: string
      }
      if (frame.id !== 'remote-probe-1' && frame.id !== 'remote-probe-2') return
      const pass = (extra: Partial<ProbeResult>): void => {
        window.clearTimeout(timeout)
        finish({
          status: 'PASS',
          mode: transport.mode,
          openMode,
          firstReplyMode,
          modes,
          reply: frame.data,
          href: location.href,
          ...extra,
        })
        if (!hold) transport.close()
      }
      if (frame.type === 'error') {
        window.clearTimeout(timeout)
        finish({ status: 'FAIL', error: frame.message || 'remote RPC error', mode: transport.mode, modes })
        transport.close()
        return
      }
      if (frame.id === 'remote-probe-1') {
        // 没有 WebRTC 的场景只会留在中继上:第一条应答到了就算通过
        firstReplyMode = transport.mode
        // 没有 WebRTC 的场景只会留在中继上:第一条应答到了就算通过
        if (forceRelay) pass({ upgradedTo: null, upgradeMs: null })
        return
      }
      pass({
        upgradedTo: 'p2p',
        upgradeMs: openedAt ? upgradedAt - openedAt : null,
      })
    } catch (error) {
      finish({ status: 'FAIL', error: error instanceof Error ? error.message : String(error) })
    }
  })
  transport.addEventListener('close', () => {
    window.clearTimeout(timeout)
    w.__eaRemoteTransportClosed = true
    w.__eaRemoteCloseReason = transport.closeReason ?? null
    if (!w.__eaRemoteProbe) {
      finish({ status: 'FAIL', error: 'remote transport closed', mode: transport.mode, modes })
    }
  })
}
