// =============================================================
// CompletionCard — 批完汇报卡(任务详情顶部)
// 批完之后才出现: 第一句说批完了、有没有要处理的卷、发布没发布;下面列「需要你处理」
// 的卷(认不出的卷逐份带卷面读到的姓名与候选名),一键跳到试卷表;考试卷带 AI 写的结果摘要。
// 数据来自任务本身(判据 collectGradingAttention)与这一次的批完汇报(是不是被拦下没发布)。
// =============================================================

import { collectGradingAttention, isHomeworkTask } from '@shared/grading-helpers'
import type { GradingCompletedEvent, GradingTask } from '@shared/types'
import { useT } from '../../../i18n'
import {
  type CompletionLevel,
  gradingAttentionLines,
  gradingCompletionHeadline,
} from '../../../lib/grading-completion-text'
import { btnStyle, cn } from '../../../lib/ui-utils'

/** 批完汇报的语气底色: 成功绿 / 提醒琥珀 / 错误红(汇报卡与一键全包的结果卡共用) */
export const COMPLETION_TONE_CLS: Record<CompletionLevel, string> = {
  success:
    'border-green-200 bg-green-50/60 text-green-800 dark:border-green-500/25 dark:bg-green-500/10 dark:text-green-200',
  warning:
    'border-amber-200 bg-amber-50/60 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200',
  error:
    'border-red-200 bg-red-50/60 text-red-800 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-200',
}

interface CompletionCardProps {
  task: GradingTask
  /** 这一次的批完汇报;换页后可能没有,那就只按任务本身说 */
  completion?: GradingCompletedEvent
  /** 跳到试卷表(认不出的卷在那里一键归组) */
  onJumpToPapers: () => void
}

export function CompletionCard({ task, completion, onJumpToPapers }: CompletionCardProps) {
  const { t } = useT()
  // 批完之后才出现。没有这一次的汇报时(换页回来)只认「待复核 / 已发布」: 刚导入、还没批的任务里
  // 没认出的卷是常态, 不是「批完了」的证据; 批改进行中同样不说。
  if (task.status === 'grading') return null
  if (completion === undefined && task.status !== 'review' && task.status !== 'published')
    return null

  const attention = collectGradingAttention(task)
  // 日常作业的那段话是讲评建议,作业汇总卡里已经有了,这里不重复
  const summary = isHomeworkTask(task) ? undefined : task.completionSummary
  // 这一次的汇报到了就一定说(哪怕是「没能开始」); 没有汇报时, 没要处理的卷也没摘要就不出现
  if (completion === undefined && attention.total === 0 && !summary) return null

  const headline = gradingCompletionHeadline(task, completion)
  const lines = gradingAttentionLines(attention)

  return (
    <section
      aria-label={t('page.grading.completion.title', '批完汇报')}
      data-testid="grading-completion-card"
      className={cn('rounded-lg border px-3 py-2 text-xs', COMPLETION_TONE_CLS[headline.level])}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{headline.text}</span>
        {attention.total > 0 && (
          <button
            type="button"
            onClick={onJumpToPapers}
            className={btnStyle('secondary')}
            data-testid="grading-completion-jump"
          >
            {t('page.grading.completion.goPapers', '去试卷表处理')}
          </button>
        )}
      </div>
      {completion?.error !== undefined && <p className="mt-2 break-words">{completion.error}</p>}
      {lines.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-4">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {summary && (
        <p className="mt-2 whitespace-pre-wrap break-words text-gray-700 dark:text-gray-300">
          {summary}
        </p>
      )}
    </section>
  )
}
