// =============================================================
// grading-completion-text — 批完汇报在批改页上的文字(纯函数)
// 汇报卡的第一句、「需要你处理」清单、一键全包的回执: 都按数据拼、不等模型;判据只有 collectGradingAttention 一份。
// 通知中心那一条(gradingCompletionNotification)在 grading-completion-notification 里 —— 它挂在入口包里的
// 通知监听器上, 不能把这里连同批改域的判据一起拖进入口; 这里原样转出去, 批改页的调用点不用改。
// =============================================================

import type { AutopilotStage, GradingAutopilotOutcome } from '@shared/api/grading'
import { collectGradingAttention, isHomeworkTask } from '@shared/grading-helpers'
import type { GradingAttention, GradingCompletedEvent, GradingTask } from '@shared/types'
import { tr } from '../i18n'
import type { CompletionLevel } from './grading-completion-notification'

export type { CompletionLevel } from './grading-completion-notification'
export { gradingCompletionNotification } from './grading-completion-notification'

/** 一键全包的调用结果: 输入有问题(任务没建)是 failed; 走到建任务之后都是 outcome(可能 ok=false) */
export type AutopilotRunResult =
  | { status: 'outcome'; outcome: GradingAutopilotOutcome }
  | { status: 'failed'; error: string }

/**
 * 汇报卡的第一句。有这一次的汇报时先说它的结论(没能开始 / 已中止 / 没批出结果 —— 都不能说成「批完了」),
 * 再说批完了: 有没有要处理的卷、发布没发布。换页回来没有汇报时只按任务本身说。
 */
export function gradingCompletionHeadline(
  task: GradingTask,
  completion?: GradingCompletedEvent,
): { level: CompletionLevel; text: string } {
  const attention = collectGradingAttention(task)
  if (completion?.error !== undefined) {
    return {
      level: 'error',
      text: tr('page.grading.completion.notStarted', {}, '批改没能开始'),
    }
  }
  if (completion?.aborted) {
    return {
      level: 'warning',
      text: tr(
        'page.grading.completion.aborted',
        { n: completion.gradedCount },
        '批改已中止：已批 {n} 份',
      ),
    }
  }
  if (completion !== undefined && completion.gradedCount === 0) {
    return {
      level: 'error',
      text: tr('page.grading.completion.noResult', {}, '没有批出结果'),
    }
  }
  if (completion?.heldBack) {
    return {
      level: 'warning',
      text: tr(
        'page.grading.completion.heldBack',
        { n: attention.total },
        '批完了：有 {n} 份需要你看，先不发布',
      ),
    }
  }
  if (task.status === 'published') {
    return {
      level: 'success',
      text: tr('page.grading.completion.published', {}, '批完了，成绩已发布'),
    }
  }
  if (attention.total > 0) {
    return {
      level: 'warning',
      text: tr(
        'page.grading.completion.needsReview',
        { n: attention.total },
        '批完了：有 {n} 份需要你看',
      ),
    }
  }
  if (isHomeworkTask(task)) {
    return {
      level: 'success',
      text: tr('page.grading.completion.doneHomework', {}, '批完了，全部批好'),
    }
  }
  return {
    level: 'success',
    text: tr('page.grading.completion.done', {}, '批完了，全部批好，等你复核'),
  }
}

/**
 * 「需要你处理」清单的每一行: 没认出的卷逐份列出(卷面读到什么、名单里可能是谁),
 * 其余三类按份数;没有任何一类时是空数组。
 */
export function gradingAttentionLines(attention: GradingAttention): string[] {
  const lines: string[] = []
  for (const paper of attention.unrecognized) {
    const who =
      paper.name.length > 0
        ? tr(
            'page.grading.completion.unrecognizedNamed',
            { name: paper.name },
            '没认出的卷：卷面写着「{name}」',
          )
        : tr('page.grading.completion.unrecognizedUnnamed', {}, '没认出的卷：没读出姓名')
    const number =
      paper.number.length > 0
        ? tr('page.grading.completion.numberSuffix', { number: paper.number }, '，编号 {number}')
        : ''
    const candidates =
      paper.candidates.length > 0
        ? tr(
            'page.grading.completion.candidatesSuffix',
            { names: paper.candidates.join('、') },
            '，名单里可能是：{names}',
          )
        : tr('page.grading.completion.noCandidateSuffix', {}, '，名单里没有对得上的')
    lines.push(`${who}${number}${candidates}`)
  }
  if (attention.failed > 0) {
    lines.push(
      tr(
        'page.grading.completion.failedLine',
        { n: attention.failed },
        '{n} 份批改失败：可以点「重试失败试卷」',
      ),
    )
  }
  if (attention.lowConfidence > 0) {
    lines.push(
      tr(
        'page.grading.completion.lowLine',
        { n: attention.lowConfidence },
        '{n} 份有 AI 把握低的题：建议看一眼',
      ),
    )
  }
  if (attention.disputed > 0) {
    lines.push(
      tr(
        'page.grading.completion.disputedLine',
        { n: attention.disputed },
        '{n} 份双评分歧：等你仲裁',
      ),
    )
  }
  return lines
}

/**
 * 一键全包的回执到了、弹层却已经关了(教师点了「在后台继续」): 改送通知中心的那一条 ——
 * 不然任务停在了哪一步、或者根本没建成, 没有任何地方说得出来。弹层还开着时不用它(弹层里已经说了)。
 */
export function autopilotReceiptNotification(
  result: AutopilotRunResult,
  taskName: string,
  stageLabel: (stage: AutopilotStage) => string,
): { level: CompletionLevel; title: string; message?: string; target?: string } {
  if (result.status === 'failed') {
    return {
      level: 'error',
      title: tr('notif.grading.autopilotFailed', { name: taskName }, '没能交给 AI — {name}'),
      message: result.error,
    }
  }
  const outcome = result.outcome
  const target = `/grading?task_id=${encodeURIComponent(outcome.taskId)}`
  if (!outcome.ok) {
    return {
      level: 'warning',
      title: tr(
        'notif.grading.autopilotStopped',
        { name: taskName },
        '任务建好了，但有一步没走完 — {name}',
      ),
      message: `${tr('page.grading.autopilot.stoppedAt', { stage: stageLabel(outcome.stage) }, '停在：{stage}')}。${outcome.error}`,
      target,
    }
  }
  if (!outcome.gradingStarted) {
    return {
      level: 'warning',
      title: tr(
        'notif.grading.autopilotNotStarted',
        { name: taskName },
        '任务建好了，还没开始批改 — {name}',
      ),
      message: tr(
        'page.grading.autopilot.notStartedHint',
        {},
        '还没开始批改：打开任务，归组好试卷后点「开始 AI 批改」',
      ),
      target,
    }
  }
  return {
    level: 'success',
    title: tr('notif.grading.autopilotStarted', { name: taskName }, '已经开始批改 — {name}'),
    message:
      tr(
        'page.grading.autopilot.startedSummary',
        { papers: outcome.papers, assigned: outcome.assigned },
        '导入了 {papers} 份作业，认出 {assigned} 份',
      ) +
      (outcome.unresolved > 0
        ? tr(
            'page.grading.autopilot.unresolvedSuffix',
            { n: outcome.unresolved },
            '，还有 {n} 份没认出是谁的（批完后会列在「需要你处理」里）',
          )
        : ''),
    target,
  }
}
