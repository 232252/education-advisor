// =============================================================
// ConnectionCenterPanel — 连接中心弹出面板
//
// dsh-im 通过固定 /im/ 同源代理嵌入 iframe；token 和宿主地址只在主进程。
// 桌面 WebContentsView 是可选优化，正常 Web 流程不依赖坐标测量。
// =============================================================

import type { RemoteConnectionMode } from '@shared/remote-protocol'
import { Settings, X } from 'lucide-react'
import { type RefObject, useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { remoteBasePath } from '../../lib/remote-transport'

const PANEL_GAP = 8
const PANEL_MIN_WIDTH = 480
const PANEL_MIN_HEIGHT = 420
/** 官方 IM 页在视口窄于 840px 时改成上下堆叠，频道栏会挤到二维码上面。 */
const IM_TWO_COLUMN_WIDTH = 860

interface ConnectionCenterPanelProps {
  onClose: () => void
  anchorRef: RefObject<HTMLElement | null>
  panelRef: RefObject<HTMLDivElement | null>
}

interface PanelBox {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 贴在侧栏右侧，占满剩余窗口；只用于 React 外壳定位，不测量 iframe 坐标。
 */
export function computePanelBox(
  anchor: HTMLElement,
  viewport: { width: number; height: number } = {
    width: window.innerWidth,
    height: window.innerHeight,
  },
): PanelBox {
  const entry = anchor.getBoundingClientRect()
  const aside = anchor.closest('aside')
  const sidebarRight = aside?.getBoundingClientRect().right ?? entry.right
  let left = Math.max(PANEL_GAP, Math.round(sidebarRight + PANEL_GAP))
  let width = Math.round(viewport.width - left - PANEL_GAP)
  if (width < IM_TWO_COLUMN_WIDTH) {
    left = PANEL_GAP
    width = Math.round(viewport.width - PANEL_GAP * 2)
  }
  const maxWidth = Math.max(0, Math.round(viewport.width - left - PANEL_GAP))
  const maxHeight = Math.max(0, Math.round(viewport.height - PANEL_GAP * 2))
  // 窗口放得下最小尺寸时再守住下限。放不下就贴住窗口，避免关闭按钮被挤出屏幕。
  width = Math.min(Math.max(width, Math.min(PANEL_MIN_WIDTH, maxWidth)), maxWidth)
  return { left, top: PANEL_GAP, width, height: maxHeight }
}

export function ConnectionCenterPanel({
  onClose,
  anchorRef,
  panelRef,
}: ConnectionCenterPanelProps) {
  const { t } = useT()
  const openFailed = t('connectionCenter.im.openFailed', 'IM 面板没有打开')
  const navigate = useNavigate()
  const [attempt, setAttempt] = useState(0)
  const [pos, setPos] = useState<PanelBox>(() => {
    const anchor = anchorRef.current
    if (anchor && typeof window !== 'undefined') return computePanelBox(anchor)
    return {
      left: PANEL_GAP,
      top: PANEL_GAP,
      width:
        typeof window === 'undefined'
          ? PANEL_MIN_WIDTH
          : Math.min(PANEL_MIN_WIDTH, Math.max(0, window.innerWidth - PANEL_GAP * 2)),
      height:
        typeof window === 'undefined'
          ? PANEL_MIN_HEIGHT
          : Math.min(PANEL_MIN_HEIGHT, Math.max(0, window.innerHeight - PANEL_GAP * 2)),
    }
  })
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // 首开进度由 Host 事件统一推送，替代静默等待。
  const [progress, setProgress] = useState<string | null>(null)
  const [remoteMode, setRemoteMode] = useState<RemoteConnectionMode | null>(null)
  const [remoteError, setRemoteError] = useState<string | null>(null)

  useEffect(() => {
    const onMode = (event: Event): void => {
      const detail = (event as CustomEvent<{ mode?: RemoteConnectionMode; error?: string }>).detail
      if (detail?.mode) setRemoteMode(detail.mode)
      setRemoteError(detail?.error || null)
    }
    window.addEventListener('ea:remote-transport', onMode)
    return () => window.removeEventListener('ea:remote-transport', onMode)
  }, [])

  useEffect(() => {
    return getAPI().dshIm.onProgress((p) => setProgress(p.message))
  }, [])

  useEffect(() => {
    // attempt 是重试票据：即使值不变之外的渲染也不该重新启动宿主。
    void attempt
    let disposed = false
    setError(null)
    setLoaded(false)
    void getAPI()
      .dshIm.open()
      .then((result) => {
        if (!disposed && result.ok) setOpened(true)
        if (!disposed && !result.ok) setError(result.error || openFailed)
      })
      .catch((err: unknown) => {
        if (!disposed) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      disposed = true
    }
  }, [attempt, openFailed])

  useEffect(() => {
    return getAPI().dshIm.onClosed(onClose)
  }, [onClose])

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!anchor) return
    const update = () => setPos(computePanelBox(anchor))
    update()
    window.addEventListener('resize', update)
    const aside = anchor.closest('aside')
    const ro = aside ? new ResizeObserver(update) : null
    if (aside) ro?.observe(aside)
    return () => {
      window.removeEventListener('resize', update)
      ro?.disconnect()
    }
  }, [anchorRef])

  const openSettings = () => {
    onClose()
    navigate('/settings#connection')
  }

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={panelRef}
      data-testid="connection-center-panel"
      className="fixed bg-white dark:bg-surface-elevated rounded-xl shadow-2xl dark:shadow-[0_24px_64px_rgba(0,0,0,0.6)] dark:ring-1 dark:ring-white/[0.07] border border-gray-200/60 dark:border-white/[0.08] overflow-hidden z-[65] flex flex-col"
      style={{ left: pos.left, top: pos.top, width: pos.width, height: pos.height }}
    >
      <div className="flex items-center gap-2 px-2 h-9 border-b border-gray-200/70 dark:border-white/[0.07]">
        <span className="sr-only">{t('connectionCenter.title', '连接中心')}</span>
        {remoteMode && (
          <span
            className="text-[10px] text-gray-500 dark:text-gray-400"
            data-testid="remote-transport-mode"
          >
            {t(`remote.mode.${remoteMode}`, remoteMode)}
          </span>
        )}
        {remoteError && (
          <span
            className="max-w-[14rem] truncate text-[10px] text-red-500"
            title={remoteError}
            data-testid="remote-transport-error"
          >
            {remoteError}
          </span>
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={openSettings}
          className="inline-flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors px-1.5"
        >
          <Settings size={12} />
          {t('connectionCenter.openDataSync', '数据同步')}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close', '关闭')}
          className="p-1 rounded-md text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/[0.08] transition-colors"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex-1 min-h-0 bg-gray-50 dark:bg-black/20">
        {error ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm text-gray-700 dark:text-gray-200" data-testid="dsh-im-error">
              {error}
            </p>
            <button
              type="button"
              onClick={() => {
                setAttempt((value) => value + 1)
              }}
              className="text-xs px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
            >
              {t('common.retry', '重试')}
            </button>
          </div>
        ) : (
          <div className="relative w-full h-full" data-testid="dsh-im-viewport">
            {opened ? (
              <>
                <iframe
                  title="dsh-im"
                  data-testid="dsh-im-frame"
                  src={remoteBasePath('/im/')}
                  referrerPolicy="same-origin"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
                  className="absolute inset-0 w-full h-full border-0 bg-white"
                  onLoad={() => {
                    setLoaded(true)
                    setProgress(null)
                  }}
                />
                {!loaded && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-black/20">
                    <span className="animate-pulse">
                      {t('connectionCenter.im.loading', '正在打开 IM 插件…')}
                    </span>
                    {progress && (
                      <span
                        data-testid="dsh-im-progress"
                        className="text-xs text-gray-400 dark:text-gray-500 max-w-[80%] truncate"
                      >
                        {progress}
                      </span>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                <span className="animate-pulse">
                  {t('connectionCenter.im.loading', '正在打开 IM 插件…')}
                </span>
                {progress && (
                  <span
                    data-testid="dsh-im-progress"
                    className="text-xs text-gray-400 dark:text-gray-500 max-w-[80%] truncate"
                  >
                    {progress}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
