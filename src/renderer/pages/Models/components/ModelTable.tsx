// =============================================================
// ModelTable — 一家服务商的模型表(从 ProviderCard 拆出)
// 桌面:一张表(模型 / 思考档位 / 上下文 / 最大输出 / 价格 / 推理与图片 / 当前 / 操作);
// 紧凑布局:一行一张卡片。每个模型都能「设为当前模型」(写 dsh 的 agent-default-model)。
// 自定义模型的编辑(属性 + Base URL)在 CustomModelRow;空串 / 非正整数前端就拒。
// =============================================================

import type { ModelInfo, ProviderInfo } from '@shared/types'
import { type ReactNode, useState } from 'react'
import { EmptyState } from '../../../components/EmptyState'
import { tr, useT } from '../../../i18n'
import { btnStyle, cn, INPUT_BASE } from '../../../lib/ui-utils'
import { toast } from '../../../stores/toastStore'
import { selectCurrentModel, useCurrentModel } from '../hooks/useCurrentModel'
import { modelCostEditFields, modelCostUpdatesFromEdit } from '../lib/format'
import { READABLE_PLACEHOLDER } from '../lib/ui'
import { CustomModelRow } from './CustomModelRow'
import { ModelRow } from './ModelRow'

type UpdateCustomModel = (
  providerId: string,
  modelId: string,
  updates: Record<string, unknown>,
) => undefined | boolean | Promise<undefined | boolean>

interface ModelTableProps {
  provider: ProviderInfo
  models: ModelInfo[]
  modelsLoading: boolean
  /** 紧凑布局:表格改成堆叠的卡片 */
  compact?: boolean
  onAddCustomModel?: (providerId: string, modelId: string) => void
  onUpdateCustomModel?: UpdateCustomModel
  onDeleteCustomModel?: (providerId: string, modelId: string) => void
}

export function ModelTable({
  provider: p,
  models,
  modelsLoading,
  compact = false,
  onAddCustomModel,
  onUpdateCustomModel,
  onDeleteCustomModel,
}: ModelTableProps) {
  const { t } = useT()
  const { current } = useCurrentModel()
  const [customModelInput, setCustomModelInput] = useState('')
  const [editingModelId, setEditingModelId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<Record<string, string>>({})

  const handleSetCurrent = async (m: ModelInfo) => {
    // 写 dsh 的当前模型、同步进对话的店、让读当前模型的地方重新读
    const result = await selectCurrentModel(p.id, m.id)
    if (!result.ok) {
      toast.error(
        tr('page.models.current.saveFailed', { err: result.error }, '当前模型没有保存上：{err}'),
      )
      return
    }
    toast.success(tr('models.toast.currentModelSet', { model: m.name }, '当前模型已换成 {model}'))
  }

  const saveEdit = async (m: ModelInfo, update: UpdateCustomModel | undefined) => {
    if (!update) {
      setEditingModelId(null)
      return
    }
    // batch142: 空串/非正整数前端拒绝 — Number('')=0
    // 触发主进程整批拒收,原表单无条件关闭把名称/
    // BaseURL 等合法修改一并丢掉(batch68 同型)。
    const cw = Number(editForm.contextWindow)
    const mo = Number(editForm.maxOutputTokens)
    const badField =
      editForm.contextWindow.trim() === '' || !Number.isInteger(cw) || cw <= 0
        ? t('page.models.provider.thContext', '上下文窗口')
        : editForm.maxOutputTokens.trim() === '' || !Number.isInteger(mo) || mo <= 0
          ? t('page.models.provider.thMaxOutput', '最大输出')
          : null
    if (badField) {
      toast.warning(
        tr('page.models.row.positiveIntRequired', { field: badField }, '{field} 须为正整数'),
      )
      return // 保留编辑态
    }
    const updates: Record<string, unknown> = {}
    if (editForm.name !== m.name) updates.name = editForm.name
    if (editForm.api !== m.api) updates.api = editForm.api
    if (cw !== m.contextWindow) updates.contextWindow = cw
    if (mo !== m.maxOutputTokens) updates.maxOutputTokens = mo
    Object.assign(updates, modelCostUpdatesFromEdit(m, editForm))
    if ((editForm.supportsReasoning === 'true') !== m.supportsReasoning) {
      updates.supportsReasoning = editForm.supportsReasoning === 'true'
    }
    if ((editForm.supportsImage === 'true') !== (m.supportsImage ?? false)) {
      updates.supportsImage = editForm.supportsImage === 'true'
    }
    if (editForm.baseUrl !== (m.baseUrl || '')) updates.baseUrl = editForm.baseUrl
    const ok = await update(p.id, m.id, updates)
    // 失败保留编辑态(修改不丢);旧 void 回调返回
    // undefined 视为已受理,保持原关闭行为。
    if (ok === false) return
    setEditingModelId(null)
  }

  const renderModel = (m: ModelInfo): ReactNode => {
    // 目录里的模型改不了也删不掉:编辑 / 删除只给自定义模型
    const canEdit = Boolean(m.isCustom && onUpdateCustomModel)
    const canDelete = Boolean(m.isCustom && onDeleteCustomModel)
    if (editingModelId === m.id) {
      return (
        <CustomModelRow
          key={m.id}
          model={m}
          editForm={editForm}
          onChange={setEditForm}
          onCancel={() => setEditingModelId(null)}
          onSave={() => void saveEdit(m, onUpdateCustomModel)}
          compact={compact}
        />
      )
    }
    return (
      <ModelRow
        key={m.id}
        model={m}
        compact={compact}
        isCurrent={current.provider === p.id && current.model === m.id}
        onSetCurrent={() => void handleSetCurrent(m)}
        onStartEdit={
          canEdit
            ? () => {
                setEditingModelId(m.id)
                setEditForm({
                  name: m.name,
                  api: m.api,
                  contextWindow: String(m.contextWindow),
                  maxOutputTokens: String(m.maxOutputTokens),
                  ...modelCostEditFields(m),
                  supportsReasoning: m.supportsReasoning ? 'true' : 'false',
                  supportsImage: m.supportsImage ? 'true' : 'false',
                  baseUrl: m.baseUrl || '',
                })
              }
            : undefined
        }
        onDelete={
          canDelete && onDeleteCustomModel ? () => onDeleteCustomModel(p.id, m.id) : undefined
        }
      />
    )
  }

  const hasModelActions = Boolean(onUpdateCustomModel || onDeleteCustomModel)

  return (
    <div className="space-y-2">
      <div className="text-xs text-gray-500 dark:text-gray-400 font-medium">
        {t('page.models.provider.modelList')}
      </div>
      {modelsLoading ? (
        <div className="text-sm text-gray-500 dark:text-gray-400 py-3 text-center">
          {t('page.models.provider.loadingModels')}
        </div>
      ) : models.length === 0 ? (
        <EmptyState icon="📦" title={t('page.models.provider.noModels')} className="py-3" />
      ) : compact ? (
        <ul className="space-y-2">{models.map(renderModel)}</ul>
      ) : (
        // 表格只在自己的容器里横向滚动(窄窗口时不撑破卡片)
        <div className="bg-gray-100 dark:bg-surface-tertiary rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-gray-200 dark:border-white/[0.06] text-gray-600 dark:text-gray-400">
                <th className="text-left px-3 py-2 font-medium">
                  {t('page.models.provider.thModel')}
                </th>
                <th className="text-left px-3 py-2 font-medium">
                  {t('page.models.provider.thThinking', '思考档位')}
                </th>
                <th className="text-right px-3 py-2 font-medium">
                  {t('page.models.provider.thContext')}
                </th>
                <th className="text-right px-3 py-2 font-medium">
                  {t('page.models.provider.thMaxOutput')}
                </th>
                <th className="text-right px-3 py-2 font-medium">
                  {t('page.models.provider.thInputCost')}
                </th>
                <th className="text-right px-3 py-2 font-medium">
                  {t('page.models.provider.thOutputCost')}
                </th>
                <th className="text-center px-3 py-2 font-medium">
                  {t('page.models.provider.thReasoning')}
                </th>
                <th className="text-center px-3 py-2 font-medium">
                  {t('page.models.provider.thCurrent', '当前')}
                </th>
                {hasModelActions && (
                  <th className="text-center px-3 py-2 font-medium w-20">
                    {t('page.models.provider.thActions')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>{models.map(renderModel)}</tbody>
          </table>
        </div>
      )}
      {/* 添加自定义模型 */}
      {onAddCustomModel && p.hasApiKey && (
        <div className={cn('flex gap-2 items-center mt-2', compact && 'flex-col !items-stretch')}>
          <input
            type="text"
            aria-label={t('page.models.provider.customModelPlaceholder')}
            value={customModelInput}
            onChange={(e) => setCustomModelInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && customModelInput.trim()) {
                onAddCustomModel(p.id, customModelInput.trim())
                setCustomModelInput('')
              }
            }}
            placeholder={t('page.models.provider.customModelPlaceholder')}
            className={cn(
              INPUT_BASE,
              'flex-1 text-xs px-3 py-1.5',
              READABLE_PLACEHOLDER,
              compact && 'w-full',
            )}
          />
          <button
            type="button"
            onClick={() => {
              if (customModelInput.trim()) {
                onAddCustomModel(p.id, customModelInput.trim())
                setCustomModelInput('')
              }
            }}
            className={cn(btnStyle('primary'), compact && 'w-full')}
          >
            {t('page.models.provider.addModel')}
          </button>
        </div>
      )}
      {/* 官方目录里已有的服务商:自定义模型会列在这里,但 dsh 只在整条路由的模型清单里认模型,
          而应用对这类路由不写清单(怕把官方目录冻住)——所以对话里用不了。写明白,不留暗坑。 */}
      {onAddCustomModel && p.hasApiKey && models.some((m) => !m.isCustom) && (
        <p className="text-[10px] text-gray-500 dark:text-gray-400">
          {t(
            'page.models.provider.customModelNotice',
            '在官方目录里已有的服务商上添加的自定义模型，对话里暂时用不了。',
          )}
        </p>
      )}
    </div>
  )
}
