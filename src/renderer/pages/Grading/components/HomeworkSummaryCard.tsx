// =============================================================
// HomeworkSummaryCard — 日常作业的作业汇总卡(纯展示)
// 已交/未交、按题情况、订正清单、讲评建议。数字来自 buildHomeworkStats
// (shared/homework-summary,与 CSV 导出、讲评建议的提示词同一份口径),
// 这里只负责显示;没有的不显示,不留空块。
// =============================================================

import type { HomeworkStats } from '@shared/homework-summary'
import { tr, useT } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'

interface HomeworkSummaryCardProps {
  stats: HomeworkStats
  /** 讲评建议(批改结束时由模型写的一段话);还没有就不传 */
  notes?: string
  className?: string
}

const HEADING_CLS = 'text-xs font-semibold text-gray-500 dark:text-gray-400'
const SUBHEADING_CLS = `mb-1 ${HEADING_CLS}`
const TEXT_CLS = 'text-xs text-gray-700 dark:text-gray-200'
const SECONDARY_CLS = 'text-xs text-gray-600 dark:text-gray-300'

export function HomeworkSummaryCard({ stats, notes, className }: HomeworkSummaryCardProps) {
  const { t } = useT()
  return (
    <section
      aria-label={t('page.grading.homework.title', '作业汇总')}
      className={cn(
        'space-y-3 rounded-xl border border-gray-200 bg-white/60 p-3 dark:border-white/10 dark:bg-white/[0.03]',
        className,
      )}
    >
      <h3 className={HEADING_CLS}>{t('page.grading.homework.title', '作业汇总')}</h3>

      {/* 交收情况 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className={`${TEXT_CLS} font-medium`}>
          {tr('page.grading.homework.submitted', { n: stats.submitted.length }, '已交 {n} 人')}
        </span>
        {stats.missing.length > 0 ? (
          <>
            <span className={`${TEXT_CLS} font-medium text-amber-700 dark:text-amber-300`}>
              {tr('page.grading.homework.missing', { n: stats.missing.length }, '未交 {n} 人')}
            </span>
            <span className={SECONDARY_CLS}>{stats.missing.join('、')}</span>
          </>
        ) : (
          <span className={SECONDARY_CLS}>
            {/* 没有名单不等于全班都交了: 名单为空时如实写未统计 */}
            {stats.rosterCount > 0
              ? t('page.grading.homework.missingNone', '全班都交了')
              : t('page.grading.homework.missingUnknown', '没有班级名单，未交未统计')}
          </span>
        )}
      </div>
      {stats.unassigned > 0 && (
        <p className={SECONDARY_CLS}>
          {tr(
            'page.grading.homework.unassigned',
            { n: stats.unassigned },
            '有 {n} 份还没认出是谁的',
          )}
        </p>
      )}
      {stats.failed > 0 && (
        <p className="text-xs text-red-700 dark:text-red-300">
          {tr('page.grading.homework.failed', { n: stats.failed }, '{n} 份批改失败')}
        </p>
      )}

      {/* 一份都没批: 按题情况与订正清单都无从谈起,不能写「全都做对了」 */}
      {stats.graded === 0 ? (
        <p className={SECONDARY_CLS}>{t('page.grading.homework.notGraded', '还没有批改结果')}</p>
      ) : (
        <>
          {/* 按题情况 */}
          <div>
            <h4 className={SUBHEADING_CLS}>{t('page.grading.homework.byQuestion', '按题情况')}</h4>
            <ul className="space-y-1">
              {stats.questions.map((q, i) => (
                <li
                  key={q.questionId}
                  className="flex flex-wrap items-center justify-between gap-x-3"
                >
                  <span className={TEXT_CLS}>
                    {i + 1}. {q.title}
                  </span>
                  <span className={SECONDARY_CLS}>
                    {tr(
                      'page.grading.homework.questionStat',
                      { wrong: q.notFull, zero: q.zero },
                      '{wrong} 人没得满分（其中 {zero} 人 0 分）',
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* 订正清单 */}
          <div>
            <h4 className={SUBHEADING_CLS}>{t('page.grading.homework.corrections', '需要订正')}</h4>
            {stats.corrections.length === 0 ? (
              <p className="text-xs text-green-700 dark:text-green-300">
                {t('page.grading.homework.noCorrections', '全都做对了')}
              </p>
            ) : (
              <ul className="space-y-0.5">
                {stats.corrections.map((c) => (
                  <li key={c.studentName} className={TEXT_CLS}>
                    {tr(
                      'page.grading.homework.correctionLine',
                      {
                        student: c.studentName,
                        questions: c.questions.map((q) => q.title).join('、'),
                      },
                      '{student}：{questions}',
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      {/* 讲评建议 */}
      <div>
        <h4 className={SUBHEADING_CLS}>{t('page.grading.homework.notes', '讲评建议（AI 写）')}</h4>
        {notes ? (
          <p className={`${TEXT_CLS} whitespace-pre-wrap leading-5`}>{notes}</p>
        ) : (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {t('page.grading.homework.notesPending', '批改结束后 AI 会写一段讲评建议')}
          </p>
        )}
      </div>
    </section>
  )
}
