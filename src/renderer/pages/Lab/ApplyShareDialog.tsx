// =============================================================
// ApplyShareDialog — 「分享申请页面」弹层
// 让中继签发一个一次性链接(10 分钟内、成功提交一次即作废),展示二维码 / 链接与倒计时。
// 只有桌面端能用:签发要经本机的远程访问 Agent(native-device 能力)。
// =============================================================

import type { RemoteApplyPayload } from '@shared/remote-protocol'
import { REMOTE_APPLY_TTL_SECONDS } from '@shared/remote-protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../components/Button'
import { QrCode } from '../../components/connection-center/QrCode'
import { useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { applyPageUrl, applySecondsLeft } from '../../lib/remote-pairing'
import { isRemoteOnline } from '../../lib/remote-status-text'
import { toast } from '../../stores/toastStore'

interface ApplyShareDialogProps {
  open: boolean
  onClose: () => void
}

type View =
  | { kind: 'loading' }
  | { kind: 'link'; url: string; payload: RemoteApplyPayload }
  | { kind: 'remote-off' }
  | { kind: 'error'; message: string }

export function ApplyShareDialog({ open, onClose }: ApplyShareDialogProps) {
  const { t } = useT()
  const navigate = useNavigate()
  const [view, setView] = useState<View>({ kind: 'loading' })
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  // 弹层关掉或重新生成后,旧请求晚到的结果不再落界面
  const requestSeq = useRef(0)

  const shareFailed = t('page.lab.apply.shareFailed', '生成申请链接失败')

  const create = useCallback(async () => {
    const seq = ++requestSeq.current
    setBusy(true)
    setCopied(false)
    setView({ kind: 'loading' })
    try {
      const status = await getAPI().remoteAccess.status()
      if (!isRemoteOnline(status)) {
        if (seq === requestSeq.current) setView({ kind: 'remote-off' })
        return
      }
      const result = await getAPI().lab.applyShare()
      const payload = result.success ? result.data : undefined
      const url = payload ? applyPageUrl(payload) : null
      if (!url || !payload) throw new Error(result.error || shareFailed)
      if (seq !== requestSeq.current) return
      setView({ kind: 'link', url, payload })
    } catch (cause) {
      if (seq === requestSeq.current) {
        setView({ kind: 'error', message: cause instanceof Error ? cause.message : String(cause) })
      }
    } finally {
      if (seq === requestSeq.current) setBusy(false)
    }
  }, [shareFailed])

  useEffect(() => {
    if (!open) return
    void create()
    return () => {
      requestSeq.current += 1
    }
  }, [open, create])

  const secondsLeft = view.kind === 'link' ? applySecondsLeft(view.payload, now) : null
  const expired = secondsLeft === 0
  // 时钟只在有未过期的链接时每秒走一步
  const ticking = open && secondsLeft !== null && secondsLeft > 0

  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [ticking])

  useEffect(() => {
    if (!open) return
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [open, onClose])

  const copyLink = async (): Promise<void> => {
    if (view.kind !== 'link') return
    try {
      await navigator.clipboard.writeText(view.url)
      setCopied(true)
    } catch {
      // 链接还留在弹层里:提示手动复制即可,不把二维码收走
      toast.error(t('page.lab.apply.copyFailed', '复制失败,请手动选中链接复制'))
    }
  }

  const openRemoteSettings = (): void => {
    onClose()
    navigate('/settings#remote')
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="lab-apply-title"
        data-testid="lab-apply-dialog"
        className="w-[26rem] max-w-[90vw] rounded-xl border border-gray-200/50 bg-white p-5 shadow-xl animate-scale-in dark:border-white/[0.08] dark:bg-surface-elevated"
      >
        <h2
          id="lab-apply-title"
          className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100"
        >
          {t('page.lab.apply.title', '分享实验申请页面')}
        </h2>
        <p className="mb-4 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
          {t(
            'page.lab.apply.hint',
            '申请人扫码或打开链接,填写要做的实验并提交。链接 {minutes} 分钟内有效,成功提交一次后作废。',
          ).replace('{minutes}', String(REMOTE_APPLY_TTL_SECONDS / 60))}
        </p>

        {view.kind === 'remote-off' && (
          <div className="space-y-3" data-testid="lab-apply-remote-off">
            <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-300">
              {t(
                'page.lab.apply.remoteOff',
                '申请链接要经中继转发到这台电脑。请先在「设置 → 远程访问」里开启远程访问。',
              )}
            </p>
            <Button variant="secondary" size="sm" onClick={openRemoteSettings} fullWidth>
              {t('page.lab.apply.openRemoteSettings', '去远程访问设置')}
            </Button>
          </div>
        )}

        {view.kind === 'error' && (
          <div className="space-y-3" data-testid="lab-apply-error">
            <p className="text-xs leading-relaxed text-red-500">{view.message}</p>
            <Button
              variant="secondary"
              size="sm"
              loading={busy}
              onClick={() => void create()}
              fullWidth
            >
              {t('common.retry', '重试')}
            </Button>
          </div>
        )}

        {view.kind === 'loading' && (
          <p className="py-10 text-center text-xs text-gray-400" data-testid="lab-apply-loading">
            {t('page.lab.apply.loading', '正在生成申请链接…')}
          </p>
        )}

        {view.kind === 'link' && (
          <div className="flex flex-col items-center gap-3" data-testid="lab-apply-qr">
            <div className={expired ? 'pointer-events-none opacity-40' : ''}>
              <QrCode value={view.url} size={176} />
            </div>
            <code
              className="max-h-16 w-full select-text overflow-y-auto break-all rounded-lg bg-gray-50 px-2 py-1.5 text-center font-mono text-[10px] text-gray-600 dark:bg-white/[0.04] dark:text-gray-300"
              data-testid="lab-apply-url"
            >
              {view.url}
            </code>
            <span
              className="text-[11px] text-gray-500 dark:text-gray-400"
              data-testid="lab-apply-countdown"
            >
              {expired
                ? t('page.lab.apply.expired', '链接已失效,请重新生成。')
                : t(
                    'page.lab.apply.countdown',
                    '二维码 {seconds} 秒后失效,成功提交一次后作废。',
                  ).replace('{seconds}', String(secondsLeft ?? 0))}
            </span>
            <div className="flex w-full gap-2">
              <Button
                variant="secondary"
                size="sm"
                className="flex-1"
                disabled={expired}
                onClick={() => void copyLink()}
                data-testid="lab-apply-copy"
              >
                {copied
                  ? t('page.lab.apply.copied', '已复制')
                  : t('page.lab.apply.copy', '复制链接')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="flex-1"
                loading={busy}
                onClick={() => void create()}
                data-testid="lab-apply-regenerate"
              >
                {t('page.lab.apply.regenerate', '重新生成')}
              </Button>
            </div>
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('common.close', '关闭')}
          </Button>
        </div>
        <p className="mt-3 text-[10px] leading-relaxed text-gray-400 dark:text-gray-500">
          {t(
            'page.lab.apply.privacy',
            '申请人填写的内容经中继转发到这台电脑,中继服务端可以读取。台账目录只向申请人展示实验名称。',
          )}
        </p>
      </div>
    </div>
  )
}
