// =============================================================
// HostConnectionBanner — 浏览器 WebUI / 远程访问里「与电脑断开了」的提示
// 手机锁屏一会儿、切到别的 App 再回来,连接常常已经断了:以前界面上一点提示都没有,
// 点哪儿都没反应,只能刷新页面。现在断线时顶上挂一条,连回来后短暂提示「已恢复」。
// 状态由 lib/web-bridge.ts 经 ea:host-connection 通报;Electron 里没有这个事件,始终不显示。
// =============================================================

import { Wifi, WifiOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import { HOST_CONNECTION_EVENT, type HostConnectionState } from '../lib/host-connection'
import { cn } from '../lib/ui-utils'

/** 连回来之后「已恢复」停留的时间 */
const RECOVERED_HINT_MS = 2500

export function HostConnectionBanner() {
  const { t } = useT()
  const [state, setState] = useState<HostConnectionState>('online')
  const [recovered, setRecovered] = useState(false)
  const stateRef = useRef<HostConnectionState>('online')

  useEffect(() => {
    let hideTimer: number | null = null
    const apply = (next: HostConnectionState): void => {
      const previous = stateRef.current
      stateRef.current = next
      if (next === 'reconnecting') {
        if (hideTimer !== null) window.clearTimeout(hideTimer)
        hideTimer = null
        setRecovered(false)
        setState('reconnecting')
        return
      }
      // 一直在连着的时候收到 online (重连成功、首连) 不用提示
      if (previous !== 'reconnecting') return
      setRecovered(true)
      setState('online')
      if (hideTimer !== null) window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(() => {
        hideTimer = null
        setRecovered(false)
      }, RECOVERED_HINT_MS)
    }
    const onConnection = (event: Event): void => {
      const next = (event as CustomEvent<{ state?: HostConnectionState }>).detail?.state
      if (next === 'reconnecting' || next === 'online') apply(next)
    }
    window.addEventListener(HOST_CONNECTION_EVENT, onConnection)
    return () => {
      window.removeEventListener(HOST_CONNECTION_EVENT, onConnection)
      if (hideTimer !== null) window.clearTimeout(hideTimer)
    }
  }, [])

  if (state !== 'reconnecting' && !recovered) return null
  const reconnecting = state === 'reconnecting'

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="host-connection-banner"
      data-state={reconnecting ? 'reconnecting' : 'online'}
      className="pointer-events-none fixed inset-x-0 z-[90] flex justify-center px-3"
      // 紧凑外壳下让开顶栏;软键盘弹出时跟着可视视口走
      style={{ top: 'calc(var(--ea-vv-top, 0px) + 3.25rem)' }}
    >
      <div
        className={cn(
          'pointer-events-auto flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium shadow-lg',
          reconnecting ? 'bg-amber-500 text-white' : 'bg-emerald-600 text-white',
        )}
      >
        {reconnecting ? (
          <>
            <WifiOff size={16} className="flex-shrink-0" />
            {t('host.connection.reconnecting', '与电脑的连接中断，正在重连…')}
          </>
        ) : (
          <>
            <Wifi size={16} className="flex-shrink-0" />
            {t('host.connection.recovered', '已恢复连接')}
          </>
        )}
      </div>
    </div>
  )
}
