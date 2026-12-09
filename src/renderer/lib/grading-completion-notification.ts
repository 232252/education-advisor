// =============================================================
// grading-completion-notification — 通知中心那一条批完汇报的标题与级别(纯函数)
//
// 单独成一个模块: 挂它的是通知监听器, 在入口包里。汇报的其余文字(汇报卡的第一句、
// 「需要你处理」的清单)连同批改域的判据在 grading-completion-text 里, 只有批改页用得到——
// 放在一起会把那一整块拖进入口(实测入口包从 402KB 涨到 412.5KB, 超预算)。
// 本模块只依赖文案函数 tr 与类型。
// =============================================================

import type { GradingCompletedEvent } from '@shared/types'
import { tr } from '../i18n'

/** 批完汇报的语气: 成功 / 提醒 / 错误(通知那一条、汇报卡、一键全包的结果卡共用) */
export type CompletionLevel = 'success' | 'warning' | 'error'

/** 通知中心那一条: 标题与级别按汇报载荷拼,一段话(有就)当详情 */
export function gradingCompletionNotification(event: GradingCompletedEvent): {
  level: CompletionLevel
  title: string
  message?: string
} {
  const name = event.taskName
  if (event.error !== undefined) {
    return {
      level: 'error',
      title: tr('notif.grading.notStarted', { name }, '批改没能开始 — {name}'),
      message: event.error,
    }
  }
  if (event.aborted) {
    return {
      level: 'warning',
      title: tr('notif.grading.aborted', { name }, '批改已中止 — {name}'),
    }
  }
  if (event.gradedCount === 0) {
    return {
      level: 'error',
      title: tr('notif.grading.noResult', { name }, '没有批出结果 — {name}'),
    }
  }
  if (event.attention.total > 0) {
    return {
      level: 'warning',
      title: tr(
        'notif.grading.needsReview',
        { name, n: event.attention.total },
        '批完了，{n} 份需要你看 — {name}',
      ),
      message: event.summary,
    }
  }
  if (event.published) {
    return {
      level: 'success',
      title: tr('notif.grading.published', { name }, '批完了，成绩已发布 — {name}'),
      message: event.summary,
    }
  }
  return {
    level: 'success',
    title: tr('notif.grading.done', { name }, '批完了，等你复核 — {name}'),
    message: event.summary,
  }
}
