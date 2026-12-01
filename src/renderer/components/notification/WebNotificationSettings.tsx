import { useState } from 'react'
import { useT } from '../../i18n'
import { isWebUiRuntime } from '../../lib/runtime-env'
import { requestWebSystemNotification, webNotificationPermission } from './web-notifications'

export function WebNotificationSettings() {
  const { t } = useT()
  const [permission, setPermission] = useState(() => webNotificationPermission())
  if (!isWebUiRuntime()) return null

  const enable = async () => {
    const next = await requestWebSystemNotification()
    setPermission(next)
  }

  return (
    <div className="border-b border-gray-200/70 px-4 py-2 dark:border-white/[0.07]">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] text-gray-600 dark:text-gray-300">
          {t('notification.system', '浏览器系统通知')}
        </span>
        <button
          type="button"
          onClick={() => void enable()}
          disabled={permission === 'granted' || permission === 'unsupported'}
          className="text-[11px] text-blue-600 disabled:text-gray-400 dark:text-blue-400 dark:disabled:text-gray-500"
        >
          {permission === 'granted'
            ? t('notification.systemEnabled', '已授权')
            : permission === 'denied'
              ? t('notification.systemDenied', '已被浏览器拒绝')
              : permission === 'unsupported'
                ? t('notification.systemUnsupported', '不支持系统通知')
                : t('notification.systemEnable', '授权系统通知')}
        </button>
      </div>
      <p className="mt-1 text-[10px] leading-relaxed text-gray-400 dark:text-gray-500">
        {t(
          'notification.systemHint',
          '授权后仅在页面前台时发送系统通知；后台、拒绝授权或不支持时，事件仍保留在应用内通知中心。',
        )}
      </p>
    </div>
  )
}
