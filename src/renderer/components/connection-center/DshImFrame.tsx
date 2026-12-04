// =============================================================
// DshImFrame — dsh-im 面板的同源 iframe(连接中心弹窗与设置页共用)
//
// dsh-im 通过固定 /im/ 同源代理嵌入;token 和宿主地址只在主进程,
// 上游会话也由主进程托管(im-proxy)。iframe 里若出现上游或代理的
// 纯文本报错(登录态失效 / 宿主未就绪),这里改成教师看得懂的中文并给出重试。
// 重试 = 先停宿主再开:宿主就绪时 open() 会直接返回原地址,换不出新的会话。
// =============================================================

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { remoteBasePath } from '../../lib/remote-transport'
import { cn } from '../../lib/ui-utils'

/** 代理与上游的错误原文片段;面板正常渲染出的页面文字里不会出现这些句子。 */
const FRAME_ERROR_PATTERN =
  /authentication required|dsh-im (?:session unavailable|host is not ready|proxy failed)/i

/**
 * iframe 当前文档若是纯文本报错,返回报错原文;否则返回 null。
 * 同源文档才读得到;读不到(跨源 / 尚未就绪)一律按正常处理。
 */
export function frameDocumentError(doc: Document | null | undefined): string | null {
  if (!doc) return null
  let text = ''
  let plain = false
  try {
    text = (doc.body?.textContent ?? '').trim()
    plain = doc.contentType === 'text/plain'
  } catch {
    return null
  }
  if (!text) return null
  return plain || FRAME_ERROR_PATTERN.test(text) ? text.slice(0, 300) : null
}

export interface DshImFrameProps {
  /** 宿主进程退出时通知外层(弹窗据此关闭);重试引起的停止不算。 */
  onClosed?: () => void
  /** iframe 容器的尺寸由调用方决定,这里只负责铺满。 */
  className?: string
}

export function DshImFrame({ onClosed, className }: DshImFrameProps) {
  const { t } = useT()
  const openFailed = t('connectionCenter.im.openFailed', 'IM 面板没有打开')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [frameError, setFrameError] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // 首开进度由 Host 事件统一推送，替代静默等待。
  const [progress, setProgress] = useState<string | null>(null)
  // 重试会先 stop()，宿主会广播一次 closed；这不是要把面板关掉。
  const restarting = useRef(false)

  useEffect(() => getAPI().dshIm.onProgress((p) => setProgress(p.message)), [])

  useEffect(() => {
    // attempt 是重试票据：即使值不变之外的渲染也不该重新启动宿主。
    void attempt
    let disposed = false
    setError(null)
    setLoaded(false)
    void getAPI()
      .dshIm.open()
      .then((result) => {
        if (disposed) return
        if (result.ok) setOpened(true)
        else setError(result.error || openFailed)
      })
      .catch((err: unknown) => {
        if (!disposed) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      disposed = true
    }
  }, [attempt, openFailed])

  useEffect(() => {
    if (!onClosed) return
    return getAPI().dshIm.onClosed(() => {
      if (!restarting.current) onClosed()
    })
  }, [onClosed])

  const restart = async () => {
    restarting.current = true
    try {
      await getAPI().dshIm.stop()
    } catch {
      // 宿主本来就没在跑也照常重开。
    }
    restarting.current = false
    setError(null)
    setFrameError(null)
    setOpened(false)
    setLoaded(false)
    setAttempt((value) => value + 1)
  }

  const retryButton = (
    <button
      type="button"
      onClick={() => void restart()}
      className="text-xs px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
    >
      {t('common.retry', '重试')}
    </button>
  )

  if (error || frameError) {
    let detail: ReactNode
    if (error) {
      detail = (
        <p className="text-sm text-gray-700 dark:text-gray-200" data-testid="dsh-im-error">
          {error}
        </p>
      )
    } else {
      const raw = frameError ?? ''
      detail = (
        <>
          <p className="text-sm text-gray-700 dark:text-gray-200">
            {t('connectionCenter.im.sessionLost', '连接中心的登录状态已失效，请重试。')}
          </p>
          <p
            className="max-w-[80%] truncate text-[11px] text-gray-400 dark:text-gray-500"
            title={raw}
            data-testid="dsh-im-frame-error"
          >
            {raw}
          </p>
        </>
      )
    }
    return (
      <div
        data-testid="dsh-im-viewport"
        className={cn(
          'relative flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center',
          className,
        )}
      >
        {detail}
        {retryButton}
      </div>
    )
  }

  const loading = (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-black/20">
      <span className="animate-pulse">{t('connectionCenter.im.loading', '正在打开 IM 插件…')}</span>
      {progress && (
        <span
          data-testid="dsh-im-progress"
          className="text-xs text-gray-400 dark:text-gray-500 max-w-[80%] truncate"
        >
          {progress}
        </span>
      )}
    </div>
  )

  return (
    <div className={cn('relative w-full h-full', className)} data-testid="dsh-im-viewport">
      {opened ? (
        <>
          <iframe
            key={attempt}
            title="dsh-im"
            data-testid="dsh-im-frame"
            src={remoteBasePath('/im/')}
            referrerPolicy="same-origin"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
            className="absolute inset-0 w-full h-full border-0 bg-white"
            onLoad={(event) => {
              const failure = frameDocumentError(event.currentTarget.contentDocument)
              if (failure) {
                setFrameError(failure)
                return
              }
              setLoaded(true)
              setProgress(null)
            }}
          />
          {!loaded && loading}
        </>
      ) : (
        loading
      )}
    </div>
  )
}
