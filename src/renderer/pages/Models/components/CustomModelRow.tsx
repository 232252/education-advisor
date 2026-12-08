// =============================================================
// CustomModelRow — 自定义模型的编辑表单(从 ModelRow 拆出)
// 桌面:一个跨全部列的单元格,里面是自带标签、放不下就换行的表单;
// 紧凑布局:一张带标签的卡片(表格在手机上放不下)。
// 为什么不按表格的列摆格子:列宽由展示行决定(「操作」列只放得下「编辑 删除」),
// 编辑时 API / 推理两个下拉被截字、「保存」「取消」折成两行。
// 校验与保存在 ModelTable(空串 / 非正整数前端就拒)。
// =============================================================

import type { ModelInfo } from '@shared/types'
import type { ReactNode } from 'react'
import { useT } from '../../../i18n'
import { btnStyle, cn } from '../../../lib/ui-utils'
import { MODEL_TABLE_COLUMNS } from './ModelRow'

export interface CustomModelRowProps {
  model: ModelInfo
  editForm: Record<string, string>
  onChange: (form: Record<string, string>) => void
  onCancel: () => void
  onSave: () => void
  compact?: boolean
}

const EDIT_INPUT = cn(
  'w-full rounded border border-gray-300 bg-white px-2 py-1.5 font-mono text-xs text-right',
  'dark:border-white/[0.08] dark:bg-surface-elevated dark:text-gray-100',
  'focus:outline-none focus:ring-2 focus:ring-blue-500/60 focus:border-transparent',
)

/** 数字输入按 DOM 顺序: [0]=上下文窗口 [1]=最大输出 [2]/[3]=费用 */
function numberField(
  editForm: Record<string, string>,
  onChange: (form: Record<string, string>) => void,
  field: 'contextWindow' | 'maxOutputTokens' | 'costPerInputToken' | 'costPerOutputToken',
  title: string,
  extra?: { step?: string },
) {
  return (
    <input
      type="number"
      step={extra?.step}
      title={title}
      aria-label={title}
      value={editForm[field] ?? ''}
      onChange={(e) => onChange({ ...editForm, [field]: e.target.value })}
      className={EDIT_INPUT}
    />
  )
}

export function CustomModelRow({
  model: m,
  editForm,
  onChange,
  onCancel,
  onSave,
  compact = false,
}: CustomModelRowProps) {
  const { t } = useT()
  const costUnit = t('page.models.row.costUnit', '美元/百万 token')
  const contextLabel = t('page.models.provider.thContext', '上下文')
  const maxOutputLabel = t('page.models.provider.thMaxOutput', '最大输出')
  const inputCostLabel = t('page.models.provider.thInputCost', '输入成本')
  const outputCostLabel = t('page.models.provider.thOutputCost', '输出成本')
  const reasoningTitle = t('page.models.row.reasoningTitle', '支持推理')
  const reasoningLabel = t('page.models.provider.thReasoning', '推理')
  const visionLabel = t('page.models.row.visionToggle', '接受图片输入')
  const apiSelect = (
    <select
      aria-label="API"
      value={editForm.api ?? ''}
      onChange={(e) => onChange({ ...editForm, api: e.target.value })}
      className={cn(EDIT_INPUT, 'text-left')}
    >
      <option value="openai-completions">openai-completions</option>
      <option value="openai-responses">openai-responses</option>
      <option value="anthropic-messages">anthropic-messages</option>
      <option value="mistral-conversations">mistral-conversations</option>
      <option value="google-generative-ai">google-generative-ai</option>
    </select>
  )
  const reasoningSelect = (
    <select
      aria-label={reasoningTitle}
      value={editForm.supportsReasoning ?? 'false'}
      onChange={(e) => onChange({ ...editForm, supportsReasoning: e.target.value })}
      className={cn(EDIT_INPUT, 'text-left')}
    >
      <option value="true">{reasoningTitle}</option>
      <option value="false">{t('page.models.provider.thinkingNone', '不推理')}</option>
    </select>
  )
  const visionCheckbox = (
    // 勾选框自己带 label(不再和「推理」下拉同处一个 label 里);桌面上的高度与同一行的输入框对齐
    <label
      className={cn(
        'flex cursor-pointer items-center gap-1 text-xs text-gray-600 dark:text-gray-400',
        compact ? 'min-h-10' : 'min-h-[30px]',
      )}
    >
      <input
        type="checkbox"
        aria-label={visionLabel}
        checked={editForm.supportsImage === 'true'}
        onChange={(e) =>
          onChange({ ...editForm, supportsImage: e.target.checked ? 'true' : 'false' })
        }
      />
      {visionLabel}
    </label>
  )
  // 两种布局都走统一按钮样式(有深色变体,字压得住底色);桌面不再用白字压浅灰 / 浅绿的小按钮
  const buttons = (
    <div className={cn('flex items-center gap-2', compact && 'w-full')}>
      <button
        type="button"
        onClick={onSave}
        className={cn(btnStyle('primary'), 'whitespace-nowrap')}
      >
        {t('page.models.row.save', '保存')}
      </button>
      <button
        type="button"
        onClick={onCancel}
        className={cn(btnStyle('secondary'), 'whitespace-nowrap')}
      >
        {t('page.models.row.cancel', '取消')}
      </button>
    </div>
  )
  const baseUrlInput = (
    <input
      type="text"
      aria-label="Base URL"
      value={editForm.baseUrl ?? ''}
      onChange={(e) => onChange({ ...editForm, baseUrl: e.target.value })}
      placeholder={t('page.models.row.baseUrlPlaceholder', '留空使用 Provider 默认值')}
      className={cn(
        'w-full rounded border border-gray-300 bg-white px-2 py-1.5 font-mono text-xs',
        'placeholder:text-gray-500 dark:border-white/[0.08] dark:bg-surface-elevated dark:text-gray-100',
        'dark:placeholder:text-gray-400',
      )}
    />
  )
  /** 「标签 + 控件」。桌面给数字栏定宽,其余按内容宽,一行放不下就换行 */
  const field = (label: string, control: ReactNode, className?: string) => (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1 text-xs text-gray-600 dark:text-gray-400',
        className,
      )}
    >
      <span>{label}</span>
      {control}
    </div>
  )

  if (compact) {
    return (
      <li className="space-y-2 rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-900/20">
        <div className="font-medium text-gray-700 dark:text-gray-200">{m.name}</div>
        <div className="font-mono text-[10px] text-gray-600 dark:text-gray-400">{m.id}</div>
        {field('API', apiSelect)}
        {field(contextLabel, numberField(editForm, onChange, 'contextWindow', contextLabel))}
        {field(maxOutputLabel, numberField(editForm, onChange, 'maxOutputTokens', maxOutputLabel))}
        {field(
          inputCostLabel,
          numberField(editForm, onChange, 'costPerInputToken', costUnit, { step: 'any' }),
        )}
        {field(
          outputCostLabel,
          numberField(editForm, onChange, 'costPerOutputToken', costUnit, { step: 'any' }),
        )}
        {field(reasoningLabel, reasoningSelect)}
        {visionCheckbox}
        {field('Base URL', baseUrlInput)}
        {buttons}
      </li>
    )
  }

  return (
    <tr className="border-b border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/20">
      <td colSpan={MODEL_TABLE_COLUMNS} className="px-3 py-2">
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium text-gray-700 dark:text-gray-200">{m.name}</span>
          <span className="font-mono text-[10px] text-gray-600 dark:text-gray-400">{m.id}</span>
          <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-800 dark:text-amber-300">
            {t('page.models.row.custom', '自定义')}
          </span>
        </div>
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          {field('API', apiSelect)}
          {field(
            contextLabel,
            numberField(editForm, onChange, 'contextWindow', contextLabel),
            'w-28',
          )}
          {field(
            maxOutputLabel,
            numberField(editForm, onChange, 'maxOutputTokens', maxOutputLabel),
            'w-28',
          )}
          {field(
            inputCostLabel,
            numberField(editForm, onChange, 'costPerInputToken', costUnit, { step: 'any' }),
            'w-28',
          )}
          {field(
            outputCostLabel,
            numberField(editForm, onChange, 'costPerOutputToken', costUnit, { step: 'any' }),
            'w-28',
          )}
          {field(reasoningLabel, reasoningSelect)}
          {visionCheckbox}
          {field('Base URL', baseUrlInput, 'min-w-[16rem] flex-1')}
          {buttons}
        </div>
      </td>
    </tr>
  )
}
