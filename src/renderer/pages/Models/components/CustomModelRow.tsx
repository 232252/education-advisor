// =============================================================
// CustomModelRow — 自定义模型的编辑表单(从 ModelRow 拆出)
// 桌面:两行 <tr>(字段行 + Base URL 行),单元格顺序与表头一致;
// 紧凑布局:一张带标签的卡片(表格在手机上放不下)。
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
  const abilityEditor = (
    // 手机上下拉占满一行、勾选框另起一行(同一行放不下,勾选框的文字会折成两行)
    <div className={cn('flex items-center gap-2', compact && 'flex-col items-stretch')}>
      <select
        aria-label={t('page.models.row.reasoningTitle', '支持推理')}
        value={editForm.supportsReasoning ?? 'false'}
        onChange={(e) => onChange({ ...editForm, supportsReasoning: e.target.value })}
        className={cn(EDIT_INPUT, compact ? 'text-left' : 'w-auto text-left')}
      >
        <option value="true">{t('page.models.row.reasoningTitle', '支持推理')}</option>
        <option value="false">{t('page.models.provider.thinkingNone', '不推理')}</option>
      </select>
      <label
        className={cn(
          'flex cursor-pointer items-center gap-1 text-xs text-gray-500 dark:text-gray-400',
          compact && 'min-h-10',
        )}
      >
        <input
          type="checkbox"
          aria-label={t('page.models.row.visionToggle', '接受图片输入')}
          checked={editForm.supportsImage === 'true'}
          onChange={(e) =>
            onChange({ ...editForm, supportsImage: e.target.checked ? 'true' : 'false' })
          }
        />
        {/* 桌面有「推理」表头,一个 V 就够;手机上是竖排的字段,写全 */}
        {compact ? t('page.models.row.visionToggle', '接受图片输入') : 'V'}
      </label>
    </div>
  )
  // 紧凑布局走统一按钮样式(手机上不低于 40px, ADR 0015);桌面保持原来的小号按钮
  const buttons = (
    <div className={cn('flex items-center gap-1', compact && 'flex-wrap')}>
      <button
        type="button"
        onClick={onSave}
        className={
          compact
            ? btnStyle('primary')
            : 'bg-green-600 hover:bg-green-700 text-white px-2 py-0.5 rounded text-[10px] transition-colors'
        }
      >
        {t('page.models.row.save', '保存')}
      </button>
      <button
        type="button"
        onClick={onCancel}
        className={
          compact
            ? btnStyle('secondary')
            : 'bg-gray-400 hover:bg-gray-500 text-white px-2 py-0.5 rounded text-[10px] transition-colors'
        }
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
      className="w-full rounded border border-gray-300 bg-white px-2 py-0.5 font-mono text-[10px] dark:border-white/[0.08] dark:bg-surface-elevated dark:text-gray-100"
    />
  )

  if (compact) {
    // 用 div 而不是 <label> 包字段:「推理」一格里有下拉也有带 label 的勾选框,label 套 label 不合法;
    // 每个控件自己带 aria-label
    const field = (label: string, control: ReactNode) => (
      <div className="flex flex-col gap-1 text-xs text-gray-500 dark:text-gray-400">
        <span>{label}</span>
        {control}
      </div>
    )
    return (
      <li className="space-y-2 rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-900/20">
        <div className="font-medium text-gray-700 dark:text-gray-200">{m.name}</div>
        <div className="font-mono text-[10px] text-gray-400 dark:text-gray-500">{m.id}</div>
        {field('API', apiSelect)}
        {field(
          t('page.models.provider.thContext', '上下文'),
          numberField(
            editForm,
            onChange,
            'contextWindow',
            t('page.models.provider.thContext', '上下文'),
          ),
        )}
        {field(
          t('page.models.provider.thMaxOutput', '最大输出'),
          numberField(
            editForm,
            onChange,
            'maxOutputTokens',
            t('page.models.provider.thMaxOutput', '最大输出'),
          ),
        )}
        {field(
          t('page.models.provider.thInputCost', '输入成本'),
          numberField(editForm, onChange, 'costPerInputToken', costUnit, { step: 'any' }),
        )}
        {field(
          t('page.models.provider.thOutputCost', '输出成本'),
          numberField(editForm, onChange, 'costPerOutputToken', costUnit, { step: 'any' }),
        )}
        {field(t('page.models.provider.thReasoning', '推理'), abilityEditor)}
        {field('Base URL', baseUrlInput)}
        {buttons}
      </li>
    )
  }

  const cell = 'px-3 py-2'
  return (
    <>
      <tr className="bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800">
        <td className={cell}>
          <div className="font-medium text-gray-700 dark:text-gray-200">{m.name}</div>
          <div className="text-gray-400 dark:text-gray-500 font-mono text-[10px]">{m.id}</div>
          <span className="text-[9px] bg-amber-500/20 text-amber-600 dark:text-amber-400 px-1 rounded">
            {t('page.models.row.custom', '自定义')}
          </span>
          <div className="mt-1">{apiSelect}</div>
        </td>
        <td className={cell} />
        <td className={cell}>
          {numberField(
            editForm,
            onChange,
            'contextWindow',
            t('page.models.provider.thContext', '上下文'),
          )}
        </td>
        <td className={cell}>
          {numberField(
            editForm,
            onChange,
            'maxOutputTokens',
            t('page.models.provider.thMaxOutput', '最大输出'),
          )}
        </td>
        <td className={cell}>
          {numberField(editForm, onChange, 'costPerInputToken', costUnit, { step: 'any' })}
        </td>
        <td className={cell}>
          {numberField(editForm, onChange, 'costPerOutputToken', costUnit, { step: 'any' })}
        </td>
        <td className={cn(cell, 'text-center')}>{abilityEditor}</td>
        <td className={cell} />
        <td className={cn(cell, 'text-center')}>{buttons}</td>
      </tr>
      <tr className="bg-blue-50 dark:bg-blue-900/20 border-b border-blue-200 dark:border-blue-800">
        <td colSpan={MODEL_TABLE_COLUMNS} className="px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-gray-500 dark:text-gray-400 whitespace-nowrap">
              Base URL:
            </span>
            <div className="min-w-0 flex-1">{baseUrlInput}</div>
          </div>
        </td>
      </tr>
    </>
  )
}
