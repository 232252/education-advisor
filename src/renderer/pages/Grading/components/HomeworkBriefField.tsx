// =============================================================
// HomeworkBriefField — 任务详情页里日常作业的「作业要求」，可以直接改（ADR 0023 留下的那一项）
// 保存走 onUpdateTask(taskId, { homeworkBrief })，与对话里的 eaa_grading_update_task 是同一个服务入口。
// =============================================================

import { useEffect, useState } from 'react'
import { tr, useT } from '../../../i18n'
import { btnStyle, cn } from '../../../lib/ui-utils'

interface HomeworkBriefFieldProps {
  taskId: string
  homework: boolean
  brief?: string
  /** AI 批改进行中：只能看 */
  grading: boolean
  /** 别的操作在进行：按钮先禁用 */
  busy: boolean
  onUpdateTask: (taskId: string, patch: Record<string, unknown>) => Promise<boolean>
}

export function HomeworkBriefField({
  taskId,
  homework,
  brief,
  grading,
  busy,
  onUpdateTask,
}: HomeworkBriefFieldProps) {
  const { t } = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)

  // 换了任务就退出编辑：不把上一个任务的草稿带到下一个上
  // biome-ignore lint/correctness/useExhaustiveDependencies: taskId 是有意触发器，effect 体内不读它
  useEffect(() => {
    setEditing(false)
  }, [taskId])

  if (!homework) return null

  const startEditing = () => {
    setDraft(brief ?? '')
    setEditing(true)
  }
  const save = async (): Promise<void> => {
    const next = draft.trim()
    if (next === (brief ?? '')) {
      setEditing(false)
      return
    }
    setSaving(true)
    try {
      // 清空后保存传空串：服务层按「没有作业要求」处理
      const ok = await onUpdateTask(taskId, { homeworkBrief: next })
      if (ok) setEditing(false)
    } catch {
      /* 停在编辑状态，教师写的内容不丢 */
    } finally {
      setSaving(false)
    }
  }

  if (!editing) {
    return (
      <div className="flex w-full flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
        {brief && (
          <p className="min-w-0 break-words">
            {tr('page.grading.homework.briefLine', { brief }, '作业要求：{brief}')}
          </p>
        )}
        {!grading && (
          <button
            type="button"
            onClick={startEditing}
            disabled={busy}
            className={cn(btnStyle('ghost'), 'px-1.5 py-0.5 text-xs')}
          >
            {brief
              ? t('page.grading.homework.briefEdit', '修改作业要求')
              : t('page.grading.homework.briefAdd', '添加作业要求')}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="w-full space-y-1.5">
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300">
          {t('page.grading.kind.briefLabel', '作业要求（选填）')}
        </span>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
          disabled={saving}
          placeholder={t(
            'page.grading.kind.briefPlaceholder',
            '如：课本第 42 页 1–8 题；计算题要写过程',
          )}
          className="w-full rounded-md border border-gray-300 bg-white px-2 py-1.5 text-xs text-gray-900 outline-none focus:border-blue-500 dark:border-white/10 dark:bg-surface-elevated dark:text-gray-100"
        />
      </label>
      <p className="text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">
        {t(
          'page.grading.homework.briefEffect',
          'AI 拟定评分标准、写讲评建议时拿它当依据；已经批过的结果不会因此改变。',
        )}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || busy}
          className={btnStyle('primary')}
        >
          {t('common.save')}
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          disabled={saving}
          className={btnStyle('secondary')}
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  )
}
