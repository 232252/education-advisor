// =============================================================
// SecretInput — 密钥类输入框(密码框 + 显示/隐藏切换)
// 用于 feishu.appSecret 等敏感字段,默认以 •••••••• 遮蔽
// =============================================================

import { useState } from 'react'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { useT } from '../../../i18n'
import { cn, INPUT_SM } from '../../../lib/ui-utils'

export interface SecretInputProps {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  onBlur?: () => void
  inputClassName?: string
  /** 输入框的 id(外面用 <label htmlFor>、探针按 id 找它时用) */
  id?: string
  /** 外层容器追加的类(要让输入框在父级的 flex 里撑开时用) */
  className?: string
}

export function SecretInput({
  value,
  onChange,
  placeholder,
  onBlur,
  inputClassName,
  id,
  className,
}: SecretInputProps) {
  const { t } = useT()
  const compact = useCompactLayout()
  const [revealed, setRevealed] = useState(false)
  return (
    <div className={cn('flex items-center gap-1.5', className)}>
      <input
        id={id}
        type={revealed ? 'text' : 'password'}
        value={value}
        placeholder={placeholder ?? t('common.unset', '未设置')}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        className={cn(INPUT_SM, inputClassName ?? 'w-44')}
      />
      {value && (
        <button
          type="button"
          onClick={() => setRevealed((r) => !r)}
          // 紧凑布局(手机、平板竖屏)下不低于 40px —— 手机上原样只有十几像素高,点不着(ADR 0015)。
          // 跟着 useCompactLayout 走, 不借 Tailwind 的 max-md: —— 平板竖屏已经过了 md, 却是紧凑布局(ADR 0025)
          className={cn(
            'text-[10px] text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors',
            compact ? 'min-h-10 px-2.5' : 'px-1.5',
          )}
        >
          {revealed
            ? t('page.settings.secret.hide', '隐藏')
            : t('page.settings.secret.show', '显示')}
        </button>
      )}
    </div>
  )
}
