// 远程访问设置:所有者显式开启、生成一次性二维码、查看并断开当前控制者;
// 中继要求登录时,在这里登录中继账号(只登录电脑这一端,手机扫码不受影响);
// 访问钥匙:扫一次的手机以后随时能连,不要了作废。
// 是「本机 WebUI 与远程访问」卡里的下半块(上半块是局域网访问)。

import { REMOTE_DEFAULT_RELAY, type RemoteAccessStatus } from '@shared/remote-protocol'
import { useCallback, useEffect, useState } from 'react'
import { AccessKeyQr } from '../../../components/connection-center/AccessKeyQr'
import { QrCode } from '../../../components/connection-center/QrCode'
import { useAccessKey } from '../../../hooks/useAccessKey'
import { usePairingCountdown } from '../../../hooks/usePairingCountdown'
import { useT } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { pairingQrValue } from '../../../lib/remote-pairing'
import {
  isRemoteOnline,
  remoteAuthIssueText,
  remoteKeyUsageText,
  remoteModeText,
  remoteProblemText,
  remoteStateText,
} from '../../../lib/remote-status-text'
import { btnStyle, cn, INPUT_SM } from '../../../lib/ui-utils'
import { useWebUiCapability } from '../../../lib/use-web-ui-capability'
import { toast } from '../../../stores/toastStore'
import { SettingRow, ToggleSettingRow } from '../components'
import { SecretInput } from '../components/SecretInput'

/** 与中继对账号口令的下限一致(8 字节)。 */
const PASSWORD_MIN_BYTES = 8

interface RemoteAccessSectionProps {
  enabled: boolean
  /** 自部署中继:关着一律用官方中继;开着才使用下面自填的地址 */
  selfHosted: boolean
  relayUrl: string
  allowRelay: boolean
  onSave: (path: string, value: unknown) => void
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
  const [accountDraft, setAccountDraft] = useState('')
  // 口令只留在输入框里,提交后立刻清空;保存与否由主进程决定(经 keystore 加密)。
  const [passwordDraft, setPasswordDraft] = useState('')
  // remote:* 属于 native-device:桌面主窗口持有,手机 / 局域网浏览器没有。
  const nativeDevice = useWebUiCapability('native-device')

  const refresh = useCallback(async () => {
    try {
      setStatus(await getAPI().remoteAccess.status())
    } catch {
      setStatus(null)
    }
  }, [])

  useEffect(() => {
    if (!nativeDevice) return
    void refresh()
    const id = window.setInterval(() => void refresh(), 3000)
    return () => window.clearInterval(id)
  }, [refresh, nativeDevice])

  useEffect(() => setRelayDraft(relayUrl || REMOTE_DEFAULT_RELAY), [relayUrl])
  // 已保存的账号名回填,老师重新登录时只需再输一次口令。
  useEffect(() => {
    if (status?.account) setAccountDraft(status.account)
  }, [status?.account])

  // 二维码倒计时用的时钟:有未过期的配对载荷时每秒走一步。
  const { now, secondsLeft } = usePairingCountdown(status)
  const key = useAccessKey(status, setStatus)

  const run = async (action: () => Promise<RemoteAccessStatus>) => {
    setBusy(true)
    try {
      setStatus(await action())
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const submitLogin = async () => {
    setBusy(true)
    try {
      setStatus(await getAPI().remoteAccess.login(accountDraft.trim(), passwordDraft))
      toast.success(t('remote.auth.saved', '中继账号已登录并保存'))
      void refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      // 问题码以主进程为准:失败后刷一次,提示与账号名跟着变。
      void refresh()
    } finally {
      setPasswordDraft('')
      setBusy(false)
    }
  }

  if (!nativeDevice) return null

  const relay = relayDraft.trim() || REMOTE_DEFAULT_RELAY
  const relayValid = isRelayValid(relay)
  const online = isRemoteOnline(status)
  const pairingQr = pairingQrValue(status, now)
  const relayInvalid = t('remote.relayInvalid', '请输入有效的 HTTPS 中继地址')
  const authIssue = remoteAuthIssueText(status, t)
  const passwordTooShort = new TextEncoder().encode(passwordDraft).length < PASSWORD_MIN_BYTES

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
      {status?.relayAuth === 'required' && (
        <SettingRow
          path="general.remoteAccount"
          label={t('remote.account', '中继账号')}
          description={
            authIssue ??
            t(
              'remote.accountDesc',
              '这个中继要求登录。在这台电脑上登录一次即可，手机扫码不受影响。',
            )
          }
        >
          <div className="flex flex-col items-end gap-2" data-testid="remote-account">
            {status.account && (
              <span
                className="text-xs text-gray-600 dark:text-gray-300"
                data-testid="remote-account-name"
              >
                {t('remote.accountSignedIn', '已登录：{name}').replace('{name}', status.account)}
              </span>
            )}
            <input
              className={cn(INPUT_SM, 'w-56 max-w-full')}
              aria-label={t('remote.accountUser', '中继账号')}
              value={accountDraft}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setAccountDraft(event.target.value)}
            />
            <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
              <span>{t('remote.accountPassword', '密码')}</span>
              <SecretInput
                value={passwordDraft}
                onChange={setPasswordDraft}
                inputClassName="w-48"
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                data-testid="remote-account-login"
                className={cn(btnStyle('secondary'), 'text-xs')}
                disabled={busy || !accountDraft.trim() || passwordTooShort}
                onClick={() => void submitLogin()}
              >
                {status.account
                  ? t('remote.accountRelogin', '重新登录并保存')
                  : t('remote.accountLogin', '登录并保存')}
              </button>
              {status.account && (
                <button
                  type="button"
                  data-testid="remote-account-logout"
                  className={cn(btnStyle('secondary'), 'text-xs')}
                  disabled={busy}
                  onClick={() => void run(() => getAPI().remoteAccess.logout())}
                >
                  {t('remote.accountLogout', '退出登录')}
                </button>
              )}
            </div>
          </div>
        </SettingRow>
      )}
      <ToggleSettingRow
        path="general.remoteAccessAllowRelay"
        label={t('remote.allowRelay', '允许经 WSS 中继连接')}
        description={t(
          'remote.allowRelayDesc',
          '扫码后立即经中继连上，P2P/TURN 打通后自动切换；关闭时不走中继，只有 P2P/TURN 可用时才能连接。',
        )}
        value={allowRelay}
        onSave={onSave}
      />
      <SettingRow
        path="general.remoteStatus"
        label={t('remote.status', '远程状态')}
        description={
          // 登录问题与「正在重连」都用本地化提示,不摆主进程转来的原始报错。
          remoteProblemText(status, t) ||
          (online
            ? remoteModeText(status.connectionMode, t)
            : t('remote.notStarted', '尚未开始远程访问'))
        }
      >
        <div className="flex flex-col items-end gap-2 max-w-md" data-testid="remote-status">
          <span className="text-xs text-gray-600 dark:text-gray-300">
            {remoteStateText(status, t)}
          </span>
          {online && (
            <span className="text-[11px] text-gray-500 dark:text-gray-400">
              {t('remote.mode', '连接方式')}: {remoteModeText(status.connectionMode, t)}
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
        path="general.remoteAccessKey"
        label={t('remote.key.title', '访问钥匙')}
        description={
          key.unsupported
            ? t('remote.key.unsupported', '中继版本过旧，暂不支持访问钥匙。请先升级中继服务。')
            : key.notReady
              ? t('remote.key.pending', '钥匙已生成。开启远程访问后可以显示二维码。')
              : t(
                  'remote.key.desc',
                  '扫一次，这台手机以后可以随时连接，不用再扫码。作废后立即失效；要换新的，作废后重新生成。请只扫给自己的手机。',
                )
        }
      >
        <div className="flex flex-col items-end gap-2 max-w-md" data-testid="remote-key">
          {key.present && !key.unsupported && (
            <span
              className="text-[11px] text-gray-500 dark:text-gray-400"
              data-testid="remote-key-usage"
            >
              {remoteKeyUsageText(status?.accessKey, t)}
            </span>
          )}
          {!key.unsupported && (
            <div className="flex flex-wrap justify-end gap-2">
              {key.present ? (
                <>
                  <button
                    type="button"
                    data-testid="remote-key-show"
                    disabled={busy || key.busy || key.notReady}
                    onClick={() => void key.toggle()}
                    className={cn(btnStyle('secondary'), 'text-xs')}
                  >
                    {key.qr
                      ? t('remote.key.hide', '收起二维码')
                      : t('remote.key.show', '显示二维码')}
                  </button>
                  <button
                    type="button"
                    data-testid="remote-key-revoke"
                    disabled={busy || key.busy}
                    onClick={() => void key.revoke()}
                    className={cn(btnStyle(key.confirming ? 'danger' : 'secondary'), 'text-xs')}
                  >
                    {key.confirming
                      ? t('remote.key.revokeConfirm', '再点一次确认作废')
                      : t('remote.key.revokeLong', '作废访问钥匙')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  data-testid="remote-key-create"
                  disabled={busy || key.busy}
                  onClick={() => void key.create()}
                  className={cn(btnStyle('secondary'), 'text-xs')}
                >
                  {t('remote.key.create', '生成访问钥匙')}
                </button>
              )}
            </div>
          )}
          {key.qr && (
            <AccessKeyQr
              value={key.qr}
              size={208}
              busy={key.busy}
              onCopy={() => void key.copyLink()}
              testId="remote-key-qr"
            />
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
