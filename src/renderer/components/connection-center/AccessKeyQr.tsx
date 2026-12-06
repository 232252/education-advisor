// =============================================================
// AccessKeyQr — 访问钥匙的二维码:图 + 一句说明 + 复制链接
// 手机图标弹层与设置分区共用。二维码内容是 <中继>/pair#<载荷> 链接,
// 与一次性二维码同一个配对页(pair.js 按 kind 区分),没有倒计时。
// =============================================================

import { useT } from '../../i18n'
import { btnStyle, cn } from '../../lib/ui-utils'
import { QrCode } from './QrCode'

interface AccessKeyQrProps {
  /** 二维码内容:配对页链接 */
  value: string
  size: number
  busy: boolean
  onCopy: () => void
  /** 容器的测试定位;说明文字是 <testId>-hint */
  testId: string
}

export function AccessKeyQr({ value, size, busy, onCopy, testId }: AccessKeyQrProps) {
  const { t } = useT()
  return (
    <div className="flex flex-col items-center gap-2" data-testid={testId}>
      <div className="rounded-lg bg-white p-2">
        <QrCode value={value} size={size} />
      </div>
      <p
        className="text-center text-[11px] leading-relaxed text-gray-500 dark:text-gray-400"
        data-testid={`${testId}-hint`}
      >
        {t('remote.key.qrHint', '访问钥匙：扫一次，以后随时能连。作废后这台手机就连不上了。')}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={onCopy}
        className={cn(btnStyle('ghost'), 'text-xs')}
      >
        {t('remote.key.copyLink', '复制链接')}
      </button>
    </div>
  )
}
