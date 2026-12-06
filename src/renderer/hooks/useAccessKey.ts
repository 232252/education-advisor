// =============================================================
// useAccessKey — 访问钥匙的动作与展示状态(手机图标弹层与设置分区共用)
//
// 钥匙 = 一把长期有效的配对码:扫一次的手机以后凭它随时重连,不用再扫码;
// 「作废」后立即失效。载荷(含码)不进共享状态,点开二维码时才经 remote:key-show 取。
// 作废要点两下:误触一下不能把老师自己的手机关在门外。
// =============================================================

import type { RemoteAccessKeyPayload, RemoteAccessStatus } from '@shared/remote-protocol'
import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import { getAPI } from '../lib/ipc-client'
import { pairingPageUrl } from '../lib/remote-pairing'
import { isRemoteOnline } from '../lib/remote-status-text'
import { toast } from '../stores/toastStore'

/** 「作废」点过一下之后,等第二下的时间(毫秒);过时回到第一下的样子。 */
export const REVOKE_CONFIRM_MS = 5000

export interface AccessKeyController {
  /** 本机已生成访问钥匙 */
  present: boolean
  /** 中继明确不支持访问钥匙(版本过旧);没探测过时不拦 */
  unsupported: boolean
  /** 正在出示的钥匙二维码链接;没生成、没点开时为 null */
  qr: string | null
  /** 钥匙已生成,但远程访问没在跑、拿不到签好的载荷:开启后才能出示 */
  notReady: boolean
  busy: boolean
  /** 「作废」已点过一下,等第二下确认 */
  confirming: boolean
  /** 生成钥匙(已有则不换)并出示二维码 */
  create: () => Promise<void>
  /** 出示 / 收起二维码 */
  toggle: () => Promise<void>
  /** 收起二维码 */
  hide: () => void
  /** 作废钥匙:第一下进入确认,第二下才真作废 */
  revoke: () => Promise<void>
  /** 把配对页链接(含钥匙)复制到剪贴板 */
  copyLink: () => Promise<void>
}

export function useAccessKey(
  status: RemoteAccessStatus | null,
  onStatus: (next: RemoteAccessStatus) => void,
): AccessKeyController {
  const { t } = useT()
  const [payload, setPayload] = useState<RemoteAccessKeyPayload | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const confirmTimer = useRef<number | null>(null)

  const key = status?.accessKey
  const present = key?.present === true
  const unsupported = key?.relaySupported === false
  // 钥匙没了(在这边作废,或在另一处作废):二维码跟着收起。
  useEffect(() => {
    if (!present) setPayload(null)
  }, [present])
  useEffect(
    () => () => {
      if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current)
    },
    [],
  )

  /** 主进程的失败原因是英文内部信息:界面只给一句中文,原文进控制台。 */
  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await work()
    } catch (error) {
      console.error('[remote-access] access key action failed:', error)
      toast.error(t('remote.key.actionFailed', '访问钥匙操作没有完成，请稍后重试。'))
    } finally {
      setBusy(false)
    }
  }

  const create = async () =>
    run(async () => {
      onStatus(await getAPI().remoteAccess.keyCreate())
      setPayload(await getAPI().remoteAccess.keyShow())
    })

  const toggle = async () =>
    run(async () => {
      if (payload) {
        setPayload(null)
        return
      }
      const shown = await getAPI().remoteAccess.keyShow()
      if (shown) setPayload(shown)
      else toast.info(t('remote.key.notReady', '二维码还没准备好，请稍后再试。'))
    })

  const revoke = async () => {
    if (!confirming) {
      setConfirming(true)
      if (confirmTimer.current !== null) window.clearTimeout(confirmTimer.current)
      confirmTimer.current = window.setTimeout(() => {
        confirmTimer.current = null
        setConfirming(false)
      }, REVOKE_CONFIRM_MS)
      return
    }
    if (confirmTimer.current !== null) {
      window.clearTimeout(confirmTimer.current)
      confirmTimer.current = null
    }
    setConfirming(false)
    await run(async () => {
      onStatus(await getAPI().remoteAccess.keyRevoke())
      setPayload(null)
      toast.success(t('remote.key.revoked', '访问钥匙已作废，凭它连接的手机已断开。'))
    })
  }

  const link = present ? pairingPageUrl(payload) : null
  const copyLink = async () => {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
      toast.success(t('remote.key.linkCopied', '访问钥匙链接已复制'))
    } catch (error) {
      console.error('[remote-access] clipboard write failed:', error)
      toast.error(t('remote.key.copyFailed', '复制没有成功，请再试一次。'))
    }
  }

  return {
    present,
    unsupported,
    qr: link,
    notReady: present && !payload && !isRemoteOnline(status),
    busy,
    confirming,
    create,
    toggle,
    hide: () => setPayload(null),
    revoke,
    copyLink,
  }
}
