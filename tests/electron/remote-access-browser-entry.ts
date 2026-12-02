import {
  createRemoteTransport,
  readRemoteBrowserSession,
} from '../../src/renderer/lib/remote-transport'

interface ProbeResult {
  status: 'PASS' | 'FAIL'
  mode?: string
  reply?: unknown
  error?: string
  href?: string
}

const w = window as Window & { __eaRemoteProbe?: ProbeResult; __eaRemoteClosed?: boolean; __eaRemoteTransport?: unknown }
w.__eaRemoteClosed = false
window.addEventListener('ea:remote-transport', (event) => {
  const detail = (event as CustomEvent<{ mode?: string }>).detail
  if (detail?.mode === 'offline') w.__eaRemoteClosed = true
})
const finish = (result: ProbeResult): void => {
  w.__eaRemoteProbe = result
}

const session = readRemoteBrowserSession()
if (!session) {
  finish({ status: 'FAIL', error: 'missing remote browser session' })
} else {
  const forceRelay = sessionStorage.getItem('ea-remote-force-relay') === '1'
  sessionStorage.removeItem('ea-remote-force-relay')
  if (forceRelay) {
    Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true })
  }
  const transport = createRemoteTransport(session, { p2pTimeoutMs: forceRelay ? 50 : 9000 })
  w.__eaRemoteTransport = transport
  const timeout = window.setTimeout(() => {
    finish({ status: 'FAIL', error: 'remote RPC timeout', mode: transport.mode })
    transport.close()
  }, 20_000)

  transport.addEventListener('open', () => {
    transport.send(
      JSON.stringify({
        id: 'remote-probe-1',
        type: 'invoke',
        channel: 'probe:echo',
        clientId: 'remote-probe-client',
        args: ['hello-remote'],
      }),
    )
  })
  transport.addEventListener('message', (event) => {
    try {
      const frame = JSON.parse(String(event.data)) as {
        id?: string
        type?: string
        data?: unknown
        message?: string
      }
      if (frame.id !== 'remote-probe-1') return
      window.clearTimeout(timeout)
      if (frame.type === 'error') {
        finish({ status: 'FAIL', error: frame.message || 'remote RPC error', mode: transport.mode })
      } else {
        finish({
          status: 'PASS',
          mode: transport.mode,
          reply: frame.data,
          href: location.href,
        })
      }
      transport.close()
    } catch (error) {
      finish({ status: 'FAIL', error: error instanceof Error ? error.message : String(error) })
    }
  })
  transport.addEventListener('close', () => {
    window.clearTimeout(timeout)
    if (!w.__eaRemoteProbe) finish({ status: 'FAIL', error: 'remote transport closed', mode: transport.mode })
  })
}
