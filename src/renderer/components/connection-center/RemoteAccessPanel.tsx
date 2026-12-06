// =============================================================
// RemoteAccessPanel — 「远程控制」弹层(手机图标点开)
// 贴着入口按钮:下方放不下就往上开。内容:状态 / 二维码与倒计时 /
// 开启并生成二维码 / 再生成 / 断开 / 停止 / 访问钥匙 / 去远程访问设置。
// 只在打开时经 React.lazy 挂载;状态来自共享轮询(useRemoteAccessStatus)。
// =============================================================

import type { RemoteAccessStatus } from '@shared/remote-protocol'
import { X } from 'lucide-react'
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useAccessKey } from '../../hooks/useAccessKey'
import { usePairingCountdown } from '../../hooks/usePairingCountdown'
import {
  publishRemoteAccessStatus,
  useRemoteAccessLivePolling,
  useRemoteAccessStatus,
} from '../../hooks/useRemoteAccessStatus'
import { useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { pairingQrValue } from '../../lib/remote-pairing'
import {
  isRemoteOnline,
  remoteAuthIssueText,
  remoteKeyUsageText,
  remoteModeText,
  remoteProblemText,
  remoteStateText,
} from '../../lib/remote-status-text'
import { btnStyle, cn } from '../../lib/ui-utils'
import { toast } from '../../stores/toastStore'
import { AccessKeyQr } from './AccessKeyQr'
import { QrCode } from './QrCode'

const GAP = 8
const PANEL_WIDTH = 328
/** 估算高度:决定往上开还是往下开;真实高度由内容决定,超出时弹层内部滚动。 */
const ESTIMATED_HEIGHT = 520
const MIN_HEIGHT = 140

interface RemoteAccessPanelProps {
  onClose: () => void
  anchorRef: RefObject<HTMLElement | null>
  panelRef: RefObject<HTMLDivElement | null>
  /** 面板是为「出示访问钥匙」而弹开的:钥匙到位后直接把二维码出示出来,不用再点一下 */
  autoShowKey?: boolean
}

/** 右缘对齐入口按钮;下方放不下且上方更宽裕时往上开。 */
export function computePopoverStyle(
  anchor: DOMRect,
  viewport: { width: number; height: number } = {
    width: window.innerWidth,
    height: window.innerHeight,
  },
): CSSProperties {
  const left = Math.max(
    GAP,
    Math.min(Math.round(anchor.right - PANEL_WIDTH), viewport.width - PANEL_WIDTH - GAP),
  )
  const spaceBelow = viewport.height - anchor.bottom - GAP * 2
  const spaceAbove = anchor.top - GAP * 2
  const above = spaceBelow < ESTIMATED_HEIGHT && spaceAbove > spaceBelow
  if (above) {
    return {
      position: 'fixed',
      left,
      width: PANEL_WIDTH,
      bottom: viewport.height - anchor.top + GAP,
      maxHeight: Math.max(MIN_HEIGHT, Math.round(spaceAbove)),
    }
  }
  return {
    position: 'fixed',
    left,
    width: PANEL_WIDTH,
    top: Math.round(anchor.bottom + GAP),
    maxHeight: Math.max(MIN_HEIGHT, Math.round(spaceBelow)),
  }
}

export function RemoteAccessPanel({
  onClose,
  anchorRef,
  panelRef,
  autoShowKey = false,
}: RemoteAccessPanelProps) {
  const { t } = useT()
  const navigate = useNavigate()
  const { status, error } = useRemoteAccessStatus()
  useRemoteAccessLivePolling()
  const { now, secondsLeft } = usePairingCountdown(status)
  const key = useAccessKey(status, publishRemoteAccessStatus)
  // 对话工具(remote_key_create)生成钥匙后弹开面板:状态轮询拿到钥匙就出示二维码,只做一次
  const autoShownRef = useRef(false)
  useEffect(() => {
    if (!autoShowKey || autoShownRef.current || !key.present || key.busy) return
    autoShownRef.current = true
    void key.toggle()
  })

  const [busy, setBusy] = useState(false)
  const [style, setStyle] = useState<CSSProperties>(() =>
    computePopoverStyle(anchorRef.current?.getBoundingClientRect() ?? new DOMRect()),
  )

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!anchor) return
    const update = () => setStyle(computePopoverStyle(anchor.getBoundingClientRect()))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [anchorRef])

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await work()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const apply = (action: () => Promise<RemoteAccessStatus>) =>
    run(async () => publishRemoteAccessStatus(await action()))
  /** start() 在主进程是幂等的:已在跑时只是确认配置;没在跑时启动。之后再要配对码。 */
  const startAndPair = () =>
    run(async () => {
      const started = await getAPI().remoteAccess.start()
      publishRemoteAccessStatus(started)
      if (!isRemoteOnline(started)) {
        throw new Error(started.error || t('remote.control.startFailed', '远程访问没有启动成功'))
      }
      publishRemoteAccessStatus(await getAPI().remoteAccess.pair())
    })

  const online = isRemoteOnline(status)
  const running = status != null && status.state !== 'disabled'
  const pairingQr = pairingQrValue(status, now)
  // 钥匙的说明:中继太旧、或远程访问没在跑(拿不到签好的载荷)时换一句能照着做的话。
  const keyHint = key.unsupported
    ? t('remote.key.unsupported', '中继版本过旧，暂不支持访问钥匙。请先升级中继服务。')
    : key.notReady
      ? t('remote.key.pending', '钥匙已生成。开启远程访问后可以显示二维码。')
      : t(
          'remote.key.desc',
          '扫一次，这台手机以后可以随时连接，不用再扫码。作废后立即失效；要换新的，作废后重新生成。请只扫给自己的手机。',
        )
  const keyButton = cn(btnStyle('secondary'), 'flex-1 text-xs')
  // 登录问题与「正在重连」都用本地化提示,不摆主进程转来的原始报错。
  const problem = remoteProblemText(status, t) || error
  const needsLogin =
    remoteAuthIssueText(status, t) !== null && status?.authIssue !== 'relay-unreachable'
  const stateDot = cn(
    'h-2 w-2 flex-shrink-0 rounded-full',
    status?.state === 'controlled' && 'bg-blue-500',
    status?.state === 'online' && 'bg-emerald-400',
    status?.state === 'pairing' && 'bg-amber-400 animate-pulse',
    status?.state === 'error' && 'bg-red-500',
    (!status?.state || status.state === 'disabled' || status.state === 'starting') &&
      'bg-gray-300 dark:bg-gray-600',
  )

  const openSettings = () => {
    onClose()
    navigate('/settings#remote')
  }

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={panelRef}
      data-remote-access-popover=""
      data-testid="remote-access-panel"
      role="dialog"
      aria-label={t('remote.control', '远程控制')}
      style={style}
      className="fixed z-[66] flex flex-col overflow-y-auto rounded-xl border border-gray-200/70 bg-white text-gray-800 shadow-2xl dark:border-white/[0.08] dark:bg-surface-elevated dark:text-gray-100 dark:shadow-[0_24px_64px_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-center gap-2 border-b border-gray-200/70 px-4 py-2.5 dark:border-white/[0.07]">
        <span className="text-sm font-semibold" data-testid="remote-access-panel-title">
          {t('remote.control', '远程控制')}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close', '关闭')}
          className="rounded-md p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:text-gray-500 dark:hover:bg-white/[0.08] dark:hover:text-gray-300"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className={stateDot} data-testid="remote-access-panel-dot" />
          <span className="text-sm text-gray-700 dark:text-gray-200">
            {remoteStateText(status, t)}
          </span>
          {online && (
            <span className="text-[11px] text-gray-500 dark:text-gray-400">
              {remoteModeText(status.connectionMode, t)}
              {status.controllerViaKey && (
                <>
                  {' · '}
                  <span data-testid="remote-access-via-key">
                    {t('remote.key.controller', '凭访问钥匙连接')}
                  </span>
                </>
              )}
            </span>
          )}
        </div>
        {problem && (
          <p
            className="text-[11px] leading-relaxed text-red-500"
            data-testid="remote-access-panel-error"
          >
            {problem}
          </p>
        )}
        {needsLogin && (
          <button
            type="button"
            onClick={openSettings}
            data-testid="remote-access-go-login"
            className={cn(btnStyle('primary'), 'text-xs')}
          >
            {t('remote.control.goLogin', '去设置里登录中继账号')}
          </button>
        )}

        {key.qr ? (
          // 钥匙二维码摆出来时一次性二维码让位:两张并排容易扫错。
          <AccessKeyQr
            value={key.qr}
            size={176}
            busy={key.busy}
            onCopy={() => void key.copyLink()}
            testId="remote-access-key-qr"
          />
        ) : pairingQr ? (
          <div className="flex flex-col items-center gap-2" data-testid="remote-access-panel-qr">
            <div className="rounded-lg bg-white p-2">
              <QrCode value={pairingQr} size={176} />
            </div>
            <span
              className="text-[11px] text-gray-500 dark:text-gray-400"
              data-testid="remote-access-panel-countdown"
            >
              {secondsLeft !== null
                ? t('remote.qrCountdown', '二维码 {seconds} 秒后失效，仅可使用一次。').replace(
                    '{seconds}',
                    String(secondsLeft),
                  )
                : t('remote.qrHint', '用手机相机扫码，2 分钟内有效，仅可使用一次。')}
            </span>
          </div>
        ) : (
          <p className="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
            {t('remote.control.noQr', '还没有二维码。开启远程访问后生成，用手机相机扫。')}
          </p>
        )}

        <div className="flex flex-col gap-2">
          {online ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  // 要看的是一次性二维码:先把钥匙的收起来。
                  key.hide()
                  return apply(() => getAPI().remoteAccess.pair())
                }}
                className={cn(btnStyle('primary'), 'text-xs')}
              >
                {pairingQr
                  ? t('remote.control.regenerate', '再生成')
                  : t('remote.control.pair', '生成二维码')}
              </button>
              <button
                type="button"
                disabled={busy || status.controllerEpoch == null}
                onClick={() => void apply(() => getAPI().remoteAccess.revoke())}
                className={cn(btnStyle('secondary'), 'text-xs')}
              >
                {t('remote.revoke', '一键断开当前控制者')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void apply(() => getAPI().remoteAccess.stop())}
                className={cn(btnStyle('secondary'), 'text-xs')}
              >
                {t('remote.stop', '停止远程访问')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void startAndPair()}
                className={cn(btnStyle('primary'), 'text-xs')}
              >
                {t('remote.control.startAndPair', '开启并生成二维码')}
              </button>
              {running && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void apply(() => getAPI().remoteAccess.stop())}
                  className={cn(btnStyle('secondary'), 'text-xs')}
                >
                  {t('remote.stop', '停止远程访问')}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={openSettings}
            data-testid="remote-access-open-settings"
            className={cn(btnStyle('ghost'), 'text-xs')}
          >
            {t('remote.control.openSettings', '远程访问设置')}
          </button>
        </div>

        <div
          className="flex flex-col gap-2 border-t border-gray-200/70 pt-3 dark:border-white/[0.07]"
          data-testid="remote-access-key"
        >
          <span className="text-xs font-medium text-gray-700 dark:text-gray-200">
            {t('remote.key.title', '访问钥匙')}
          </span>
          <p className="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">{keyHint}</p>
          {key.present && !key.unsupported && (
            <span
              className="text-[11px] text-gray-500 dark:text-gray-400"
              data-testid="remote-access-key-usage"
            >
              {remoteKeyUsageText(status?.accessKey, t)}
            </span>
          )}
          {!key.unsupported && (
            <div className="flex gap-2">
              {key.present ? (
                <>
                  <button
                    type="button"
                    disabled={busy || key.busy || key.notReady}
                    onClick={() => void key.toggle()}
                    className={keyButton}
                  >
                    {key.qr
                      ? t('remote.key.hide', '收起二维码')
                      : t('remote.key.show', '显示二维码')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || key.busy}
                    onClick={() => void key.revoke()}
                    className={cn(
                      btnStyle(key.confirming ? 'danger' : 'secondary'),
                      'flex-1 text-xs',
                    )}
                    data-testid="remote-access-key-revoke"
                  >
                    {key.confirming
                      ? t('remote.key.revokeConfirm', '再点一次确认作废')
                      : t('remote.key.revoke', '作废')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy || key.busy}
                  onClick={() => void key.create()}
                  className={keyButton}
                  data-testid="remote-access-key-create"
                >
                  {t('remote.key.create', '生成访问钥匙')}
                </button>
              )}
            </div>
          )}
        </div>

        <p className="text-[10px] leading-relaxed text-gray-400 dark:text-gray-500">
          {t(
            'remote.control.privacy',
            '控制通道加密；页面与文件经中继转发，服务端可读取。每台电脑同时只有一个控制者。',
          )}
        </p>
      </div>
    </div>,
    document.body,
  )
}
