// =============================================================
// ApiKeyField — 服务商编辑卡里的 API Key 一行
// 密钥输入框复用设置页的 SecretInput(默认遮蔽、可显示);输入新值再点「测试连接」。
// =============================================================

import type { ProviderInfo } from '@shared/types'
import { useT } from '../../../i18n'
import { btnStyle, cn } from '../../../lib/ui-utils'
import { SecretInput } from '../../../pages/Settings/components/SecretInput'
import { READABLE_PLACEHOLDER } from '../lib/ui'

interface ApiKeyFieldProps {
  provider: ProviderInfo
  value: string
  onChange: (value: string) => void
  onTest: () => void
  onDeleteKey: () => void
  onOAuthLogin?: (providerId: string) => void
  /** 紧凑布局:按钮各占一行、不小于 40px */
  compact?: boolean
}

export function ApiKeyField({
  provider: p,
  value,
  onChange,
  onTest,
  onDeleteKey,
  onOAuthLogin,
  compact = false,
}: ApiKeyFieldProps) {
  const { t } = useT()
  const inputId = `apikey-${p.id}`
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="text-xs text-gray-500 dark:text-gray-400 font-medium">
        API Key
      </label>
      <p className="text-[10px] text-gray-500 dark:text-gray-400 mb-1">
        {t('page.models.provider.apiKeyHint')}
      </p>
      <div className={cn('flex gap-2', compact ? 'flex-col' : 'items-center')}>
        <SecretInput
          id={inputId}
          value={value}
          onChange={onChange}
          placeholder={
            p.hasApiKey
              ? t('page.models.provider.apiKeySaved')
              : t('page.models.provider.apiKeyPlaceholder')
          }
          inputClassName={cn('flex-1 min-w-0', READABLE_PLACEHOLDER)}
          className={compact ? undefined : 'flex-1 min-w-0'}
        />
        <button
          type="button"
          onClick={onTest}
          className={cn(btnStyle('primary'), 'whitespace-nowrap', compact && 'w-full')}
        >
          {t('page.models.provider.testConn')}
        </button>
        {p.hasApiKey && (
          <button
            type="button"
            onClick={onDeleteKey}
            className={cn(
              'bg-red-600/20 hover:bg-red-600/40 text-red-800 dark:text-red-300 px-3 py-2 rounded-lg text-sm transition-colors whitespace-nowrap',
              compact && 'w-full min-h-10',
            )}
          >
            {t('page.models.provider.delete')}
          </button>
        )}
        {p.supportsOAuth && (
          <button
            type="button"
            onClick={() => onOAuthLogin?.(p.id)}
            className={cn(
              'bg-gray-200 hover:bg-gray-300 dark:bg-surface-elevated dark:hover:bg-white/[0.08] px-4 py-2 rounded-lg text-sm transition-colors whitespace-nowrap',
              compact && 'w-full min-h-10',
            )}
            title={t('page.models.provider.oauthTitle')}
          >
            {t('page.models.provider.oauthLogin')}
          </button>
        )}
      </div>
    </div>
  )
}
