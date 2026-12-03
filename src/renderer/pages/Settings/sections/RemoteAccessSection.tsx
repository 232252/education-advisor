// 远程访问设置:所有者显式开启、生成一次性二维码、查看并断开当前控制者。
// 是「本机 WebUI 与远程访问」卡里的下半块(上半块是局域网访问)。

import { REMOTE_DEFAULT_RELAY, type RemoteAccessStatus } from '@shared/remote-protocol'
import { useCallback, useEffect, useState } from 'react'
import { QrCode } from '../../../components/connection-center/QrCode'
import { useT } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { pairingQrValue, pairingSecondsLeft } from '../../../lib/remote-pairing'
import { btnStyle, cn, INPUT_SM } from '../../../lib/ui-utils'
import { useWebUiCapability } from '../../../lib/use-web-ui-capability'
import { toast } from '../../../stores/toastStore'
import { SettingRow, ToggleSettingRow } from '../components'

interface RemoteAccessSectionProps {
  enabled: boolean
  /** 自部署中继:关着一律用官方中继;开着才使用下面自填的地址 */
  selfHosted: boolean
  relayUrl: string
  allowRelay: boolean
  onSave: (path: string, value: unknown) => void
}

const STATE_KEYS: Record<string, string> = {
  disabled: 'remote.state.disabled',
  starting: 'remote.state.starting',
  online: 'remote.state.online',
  pairing: 'remote.state.pairing',
  controlled: 'remote.state.controlled',
  error: 'remote.state.error',
}

const MODE_KEYS: Record<string, string> = {
  p2p: 'remote.mode.p2p',
  turn: 'remote.mode.turn',
  relay: 'remote.mode.relay',
  offline: 'remote.mode.offline',
}

function statusText(status: RemoteAccessStatus | null, t: ReturnType<typeof useT>['t']): string {
  const key =
    status?.state && Object.hasOwn(STATE_KEYS, status.state) ? STATE_KEYS[status.state] : undefined
  return key ? t(key, key) : '—'
}

function modeText(
  mode: RemoteAccessStatus['connectionMode'],
  t: ReturnType<typeof useT>['t'],
): string {
  const key = mode && Object.hasOwn(MODE_KEYS, mode) ? MODE_KEYS[mode] : undefined
  return key ? t(key, key) : '—'
}

function isRelayValid(relay: string): boolean {
  try {
    const url = new URL(relay)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

export function RemoteAccessSection({
  enabled,
  selfHosted,
  relayUrl,
  allowRelay,
  onSave,
}: RemoteAccessSectionProps) {
  const { t } = useT()
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [relayDraft, setRelayDraft] = useState(relayUrl || REMOTE_DEFAULT_RELAY)
  // 二维码倒计时用的时钟:拉到新状态或每过一秒走一步。
  const [now, setNow] = useState(() => Date.now())
  // remote:* 属于 native-device:桌面主窗口持有,手机 / 局域网浏览器没有。
  const nativeDevice = useWebUiCapability('native-device')

  const refresh = useCallback(async () => {
    try {
      setStatus(await getAPI().remoteAccess.status())
    } catch {
      setStatus(null)
    }
    setNow(Date.now())
  }, [])

  useEffect(() => {
    if (!nativeDevice) return
    void refresh()
    const id = window.setInterval(() => void refresh(), 3000)
    return () => window.clearInterval(id)
  }, [refresh, nativeDevice])

  useEffect(() => setRelayDraft(relayUrl || REMOTE_DEFAULT_RELAY), [relayUrl])

  const secondsLeft = pairingSecondsLeft(status, now)
  const counting = secondsLeft !== null
  useEffect(() => {
    if (!counting) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [counting])

  const run = async (action: () => Promise<RemoteAccessStatus>) => {
    setBusy(true)
    try {
      const next = await action()
      setStatus(next)
      setNow(Date.now())
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  if (!nativeDevice) return null

  const relay = relayDraft.trim() || REMOTE_DEFAULT_RELAY
  const relayValid = isRelayValid(relay)
  const online =
    status?.state === 'online' || status?.state === 'pairing' || status?.state === 'controlled'
  const pairingQr = pairingQrValue(status, now)
  const relayInvalid = t('remote.relayInvalid', '请输入有效的 HTTPS 中继地址')

  return (
    <div
      data-testid="remote-access-section"
      className="divide-y divide-gray-200 dark:divide-gray-700/60"
    >
      <ToggleSettingRow
        path="general.remoteAccessEnabled"
        label={t('remote.enabled', '启用远程访问')}
        description={t('remote.enabledDesc', '默认关闭，与本机/局域网 WebUI 相互独立。')}
        value={enabled}
        onSave={onSave}
      />
      <ToggleSettingRow
        path="general.remoteRelaySelfHosted"
        label={t('remote.selfHosted', '自部署中继')}
        description={t(
          'remote.selfHostedDesc',
          '默认关闭，使用官方中继。自己部署了中继服务再打开，并填写它的地址。',
        )}
        value={selfHosted}
        onSave={onSave}
      />
      {selfHosted ? (
        <SettingRow
          path="general.remoteRelayUrl"
          label={t('remote.relay', '中继服务地址')}
          description={t('remote.relayDesc', '仅允许 HTTPS。默认 https://ea.qdzwwqd.top。')}
        >
          <div className="flex flex-col items-end gap-1">
            <input
              className={cn(INPUT_SM, 'w-72 max-w-full')}
              aria-label={t('remote.relay', '中继服务地址')}
              value={relayDraft}
              onChange={(event) => setRelayDraft(event.target.value)}
              onBlur={() => {
                if (relayValid && relay !== relayUrl)
                  onSave('general.remoteRelayUrl', relay.replace(/\/$/, ''))
                else if (!relayValid) toast.error(relayInvalid)
              }}
            />
            {!relayValid && <span className="text-[11px] text-red-500">{relayInvalid}</span>}
          </div>
        </SettingRow>
      ) : (
        <SettingRow
          path="general.remoteRelayUrl"
          label={t('remote.relay', '中继服务地址')}
          description={t(
            'remote.officialRelayDesc',
            '当前使用官方中继。要用自己的中继服务，请打开上面的「自部署中继」。',
          )}
        >
          <code
            className="text-[11px] font-mono break-all text-right text-gray-500 dark:text-gray-400"
            data-testid="remote-relay-official"
          >
            {REMOTE_DEFAULT_RELAY}
          </code>
        </SettingRow>
      )}
      <ToggleSettingRow
        path="general.remoteAccessAllowRelay"
        label={t('remote.allowRelay', '允许 WSS 中继回退')}
        description={t(
          'remote.allowRelayDesc',
          'P2P/TURN 失败 9 秒后回退 WSS；关闭时仅尝试 P2P/TURN。',
        )}
        value={allowRelay}
        onSave={onSave}
      />
      <SettingRow
        path="general.remoteStatus"
        label={t('remote.status', '远程状态')}
        description={
          status?.error ||
          (online ? modeText(status.connectionMode, t) : t('remote.notStarted', '尚未开始远程访问'))
        }
      >
        <div className="flex flex-col items-end gap-2 max-w-md" data-testid="remote-status">
          <span className="text-xs text-gray-600 dark:text-gray-300">{statusText(status, t)}</span>
          {online && (
            <span className="text-[11px] text-gray-500 dark:text-gray-400">
              {t('remote.mode', '连接方式')}: {modeText(status.connectionMode, t)}
            </span>
          )}
          {status?.controllerEpoch != null && (
            <span
              className="text-[11px] text-gray-500 dark:text-gray-400"
              data-testid="remote-controller-epoch"
            >
              {t('remote.epoch', '当前控制者 epoch')}: {status.controllerEpoch}
            </span>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={cn(btnStyle('secondary'), 'text-xs')}
              disabled={busy || !enabled || !relayValid}
              onClick={() => void run(() => getAPI().remoteAccess.start())}
            >
              {t('remote.start', '开始远程访问')}
            </button>
            <button
              type="button"
              className={cn(btnStyle('secondary'), 'text-xs')}
              disabled={busy || !online}
              onClick={() => void run(() => getAPI().remoteAccess.pair())}
            >
              {t('remote.pair', '生成配对二维码')}
            </button>
            <button
              type="button"
              className={cn(btnStyle('secondary'), 'text-xs')}
              disabled={busy || status?.controllerEpoch == null}
              onClick={() => void run(() => getAPI().remoteAccess.revoke())}
            >
              {t('remote.revoke', '一键断开当前控制者')}
            </button>
            <button
              type="button"
              className={cn(btnStyle('secondary'), 'text-xs')}
              disabled={busy || status?.state === 'disabled'}
              onClick={() => void run(() => getAPI().remoteAccess.stop())}
            >
              {t('remote.stop', '停止远程访问')}
            </button>
          </div>
          {pairingQr && (
            <div className="flex flex-col items-center gap-2" data-testid="remote-pairing-qr">
              <QrCode value={pairingQr} size={208} />
              <span
                className="text-[11px] text-gray-500 dark:text-gray-400"
                data-testid="remote-pairing-countdown"
              >
                {secondsLeft !== null
                  ? t('remote.qrCountdown', '二维码 {seconds} 秒后失效，仅可使用一次。').replace(
                      '{seconds}',
                      String(secondsLeft),
                    )
                  : t('remote.qrHint', '用手机相机扫码，2 分钟内有效，仅可使用一次。')}
              </span>
            </div>
          )}
        </div>
      </SettingRow>
      <SettingRow
        path="general.remotePrivacy"
        label={t('remote.privacy', '隐私与安全')}
        description={t(
          'remote.privacyDesc',
          '控制通道加密；页面、文件及 IM 仍由中继服务转发，服务端理论上可读取。每台电脑同时只有一个控制者，新扫码会挤掉旧控制者。',
        )}
      >
        <span
          className="max-w-sm text-[11px] leading-relaxed text-amber-700 dark:text-amber-300"
          data-testid="remote-privacy"
        >
          {t(
            'remote.privacyWarning',
            '控制通道加密，但页面/文件中继服务端可读取。每台电脑同时只有一个控制者，新扫码会挤掉旧控制者。',
          )}
        </span>
      </SettingRow>
    </div>
  )
}
