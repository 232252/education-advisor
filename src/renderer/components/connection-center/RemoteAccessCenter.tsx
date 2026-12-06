// =============================================================
// RemoteAccessCenter — 手机图标入口 + 懒挂载的「远程控制」弹层
//
// 侧栏底部最左、设置「连接中心」卡标题右侧、连接中心弹窗标题栏各放一个,
// 共享同一份轮询状态(useRemoteAccessStatus)。角标状态点:
// 灰 = 关、琥珀闪烁 = 等待扫码、绿 = 在线、蓝 = 被控制、红 = 错误。
// 没有 native-device 能力(手机 / 局域网浏览器)时整个不渲染。
// =============================================================

import { Smartphone } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useRemoteAccessStatus } from '../../hooks/useRemoteAccessStatus'
import { useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { cn } from '../../lib/ui-utils'
import { useWebUiCapability } from '../../lib/use-web-ui-capability'

const RemoteAccessPanel = lazy(() =>
  import('./RemoteAccessPanel').then((m) => ({ default: m.RemoteAccessPanel })),
)

/** 弹层容器上的标记:别的外点关闭逻辑(连接中心弹窗)据此放行弹层里的点击。 */
export const REMOTE_POPOVER_SELECTOR = '[data-remote-access-popover]'

const DOT_CLASS: Record<string, string> = {
  disabled: 'bg-gray-300 dark:bg-gray-600',
  starting: 'bg-gray-400 dark:bg-gray-500 animate-pulse',
  online: 'bg-emerald-400',
  pairing: 'bg-amber-400 animate-pulse',
  controlled: 'bg-blue-500',
  error: 'bg-red-500',
}

/**
 * showPanelRequests:这一处响应主进程的 remote:show-panel(对话工具触发了配对 / 生成访问钥匙)。
 * 入口有三处(侧栏底部 / 设置卡标题 / 连接中心弹窗),只让侧栏底部那一处响应,否则三处各弹一个面板。
 */
export function RemoteAccessCenter({
  compact = false,
  showPanelRequests = false,
}: {
  compact?: boolean
  showPanelRequests?: boolean
}) {
  const { t } = useT()
  const label = t('remote.control', '远程控制')
  const nativeDevice = useWebUiCapability('native-device')
  const { status } = useRemoteAccessStatus()
  const [open, setOpen] = useState(false)
  // 弹开的原因决定面板要不要顺手出示访问钥匙的二维码
  const [showKey, setShowKey] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  // 对话里的 AI 触发了配对 / 生成访问钥匙:主进程通知电脑端弹开面板。配对码与钥匙只在这里出示,不进对话。
  useEffect(() => {
    if (!showPanelRequests || !nativeDevice) return
    return getAPI().remoteAccessEvents?.onShowPanel?.(({ reason }) => {
      setShowKey(reason === 'key')
      setOpen(true)
    })
  }, [showPanelRequests, nativeDevice])

  // 能力位被收回(例如断线重连到了远程面)时收起弹层。
  useEffect(() => {
    if (!nativeDevice) setOpen(false)
  }, [nativeDevice])

  // 点击外部关闭;Esc 在捕获阶段拦下,只关最上层的这个弹层,
  // 不让同一按键把底下的连接中心弹窗一起关掉。
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  if (!nativeDevice) return null

  const state = status?.state
  const dot = state && Object.hasOwn(DOT_CLASS, state) ? DOT_CLASS[state] : null

  return (
    <div ref={rootRef} className="relative" data-testid="remote-access-entry">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={label}
        title={label}
        aria-expanded={open}
        className={cn(
          'relative inline-flex items-center justify-center transition-colors',
          compact ? 'w-7 h-7 rounded-md' : 'w-8 h-8 rounded-lg',
          'text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300',
          'hover:bg-gray-100 dark:hover:bg-white/[0.08]',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
          open && 'bg-gray-100 dark:bg-white/[0.08] text-gray-700 dark:text-gray-300',
        )}
      >
        <Smartphone size={compact ? 14 : 16} />
        {dot && (
          <span
            data-testid="remote-access-badge"
            data-state={state}
            className={cn(
              'absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full ring-2 ring-white dark:ring-surface-elevated',
              dot,
            )}
          />
        )}
      </button>

      {open && (
        <Suspense fallback={null}>
          <RemoteAccessPanel
            onClose={() => setOpen(false)}
            anchorRef={rootRef}
            panelRef={panelRef}
            autoShowKey={showKey}
          />
        </Suspense>
      )}
    </div>
  )
}
