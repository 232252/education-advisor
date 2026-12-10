// =============================================================
// ReviewWorkbench — 教师复核工作台(双栏)
// 左: 试卷扫描件(base64 经 IPC 读取,多页纵排)
// 右: 逐题 AI 得分+依据,教师改分/评语(= grade_override 范式),
//     总评 + 生效总分实时合成(override 优先)。
// =============================================================

import {
  effectiveQuestionScore,
  effectiveTotalScore,
  markScoreFromSelection,
  paperMarkOverlays,
} from '@shared/grading-helpers'
import type { GradingPaper, GradingTask, TeacherReview } from '@shared/types'
import { useEffect, useMemo, useRef, useState } from 'react'
import { PaperScanPages } from '../../../components/print/PaperScanPages'
import { SplitPane } from '../../../components/SplitPane'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { tr, useT } from '../../../i18n'
import { btnStyle, cn, INPUT_BASE } from '../../../lib/ui-utils'
import { loadPaperImageUrls } from '../lib/paper-images'

interface ReviewWorkbenchProps {
  task: GradingTask
  paperId: string
  /** 复核序列中可切换的试卷(有 AI 结果的) */
  reviewablePapers: GradingTask['papers']
  onClose: () => void
  onNavigate: (paperId: string) => void
  onSaveReview: (taskId: string, paperId: string, review: TeacherReview) => Promise<boolean>
  onPrintMarks?: (paper: GradingPaper) => void
  printLoading?: boolean
}

export function ReviewWorkbench({
  task,
  paperId,
  reviewablePapers,
  onClose,
  onNavigate,
  onSaveReview,
  onPrintMarks,
  printLoading = false,
}: ReviewWorkbenchProps) {
  const { t } = useT()
  const paper = task.papers.find((p) => p.id === paperId)
  const seqIndex = reviewablePapers.findIndex((p) => p.id === paperId)

  // 改分/评语编辑态(初始 = 已存复核;输入为空 = 沿用 AI 值)
  const [scoreEdits, setScoreEdits] = useState<Record<string, string>>({})
  const [commentEdits, setCommentEdits] = useState<Record<string, string>>({})
  const [selectedMarks, setSelectedMarks] = useState<Record<string, number[]>>({})
  const [overall, setOverall] = useState('')
  const [imageUrls, setImageUrls] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  // 紧凑布局单栏用 (ADR 0024): 卷面缩放、一次只看一页、卷面放大到占满
  const compact = useCompactLayout()
  const [zoom, setZoom] = useState(1)
  const [pageIdx, setPageIdx] = useState(0)
  const [scanOnly, setScanOnly] = useState(false)

  // 切换试卷时重置编辑态(已存复核回填)。
  // 防呆: 只依赖 paperId — 原依赖含 paper 对象身份,批改进度 done→onRefresh
  // →setDetail 新对象→paper 引用变→未保存改分被静默清空(数据丢失)。
  // 同 paperId 的 task 刷新不得重置编辑态;仅真正切试卷才回填。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅切试卷(paperId)重置编辑态,task 刷新(同 paperId 新对象)不得清空未保存改分
  useEffect(() => {
    const review = paper?.review
    setScoreEdits(
      Object.fromEntries(
        Object.entries(review?.questions ?? {}).map(([qid, o]) => [qid, o.score?.toString() ?? '']),
      ),
    )
    setCommentEdits(
      Object.fromEntries(
        Object.entries(review?.questions ?? {}).map(([qid, o]) => [qid, o.comment ?? '']),
      ),
    )
    setSelectedMarks(
      Object.fromEntries(
        Object.entries(review?.questions ?? {})
          .filter(([, o]) => Array.isArray(o.marks) && o.marks.length > 0)
          .map(([qid, o]) => [qid, o.marks ?? []]),
      ),
    )
    setOverall(review?.overallComment ?? '')
    setZoom(1)
    setPageIdx(0)
    setScanOnly(false)
  }, [paperId])

  // 图片加载单独 effect: 依赖 paper 对象(刷新可重拉扫描件),与编辑态解耦
  const imageReqRef = useRef(0)
  useEffect(() => {
    setImageUrls([])
    if (!paper) return
    const reqId = ++imageReqRef.current
    let cancelled = false
    void (async () => {
      const urls = await loadPaperImageUrls(task.id, paper)
      if (!cancelled && reqId === imageReqRef.current) setImageUrls(urls)
    })()
    return () => {
      cancelled = true
    }
  }, [paper, task.id])

  const draftReview = useMemo<TeacherReview>(() => {
    const questions: TeacherReview['questions'] = {}
    for (const q of task.rubric) {
      const scoreText = scoreEdits[q.id]?.trim()
      const commentText = commentEdits[q.id]?.trim()
      const marks = selectedMarks[q.id]
      if (scoreText !== undefined && scoreText !== '') {
        questions[q.id] = {
          score: Number(scoreText),
          ...(commentText ? { comment: commentText } : {}),
          ...(marks && marks.length > 0 ? { marks } : {}),
        }
      } else if (marks && marks.length > 0) {
        questions[q.id] = {
          score: markScoreFromSelection(q.fullMark, q.presetMarks ?? [], marks),
          ...(commentText ? { comment: commentText } : {}),
          marks,
        }
      } else if (commentText) {
        questions[q.id] = { comment: commentText }
      }
    }
    return { questions, overallComment: overall.trim() || undefined, reviewedAt: '' }
  }, [scoreEdits, commentEdits, selectedMarks, overall, task.rubric])

  const toggleMark = (
    questionId: string,
    index: number,
    fullMark: number,
    marks: (typeof task.rubric)[number]['presetMarks'],
  ) => {
    const preset = marks ?? []
    const cur = selectedMarks[questionId] ?? []
    const next = cur.includes(index)
      ? cur.filter((x) => x !== index)
      : [...cur, index].sort((a, b) => a - b)
    setSelectedMarks((prev) => ({ ...prev, [questionId]: next }))
    setScoreEdits((scores) => ({
      ...scores,
      [questionId]: next.length > 0 ? String(markScoreFromSelection(fullMark, preset, next)) : '',
    }))
  }

  if (!paper?.ai) return null
  // 生效总分(编辑中的草稿口径实时合成)
  const draftPaper = { ...paper, review: { ...draftReview, reviewedAt: new Date().toISOString() } }
  const effectiveTotal = effectiveTotalScore(draftPaper)
  const fullMarkTotal = task.rubric.reduce((s, q) => s + q.fullMark, 0)

  const save = async () => {
    setSaving(true)
    const ok = await onSaveReview(task.id, paper.id, draftReview)
    setSaving(false)
    if (ok) onClose()
  }

  /** 紧凑布局底栏的「保存并下一份」: 存了这一份直接进下一份, 不回详情 (ADR 0024) */
  const saveAndNext = async () => {
    const next = reviewablePapers[seqIndex + 1]
    if (!next) return
    setSaving(true)
    const ok = await onSaveReview(task.id, paper.id, draftReview)
    setSaving(false)
    if (ok) onNavigate(next.id)
  }

  // 头部标题、导航按钮、逐题给分、底栏各写一份, 两种布局共用 (桌面 DOM 不变)
  const headerTitle = (
    <>
      <button
        type="button"
        onClick={onClose}
        className={cn(btnStyle('ghost'), '!px-2', compact && 'min-w-10')}
        aria-label={t('page.grading.review.back')}
      >
        ←
      </button>
      <h2 className="flex-1 truncate text-sm font-semibold">
        {paper.studentName ?? t('page.grading.papers.unassigned')}
        <span className="ml-2 text-xs font-normal text-gray-500">
          {tr('page.grading.review.paperIndex', {
            n: seqIndex + 1,
            total: reviewablePapers.length,
          })}
        </span>
        {paper.aiSecondary && (
          <span className="ml-2 inline-flex items-center gap-1">
            <span className="rounded-full bg-blue-50 px-1.5 py-px text-[10px] text-blue-600 dark:bg-blue-500/15 dark:text-blue-300">
              {t('page.grading.review.dualBadge', '双评')}
            </span>
            {(paper.disputedQuestions?.length ?? 0) > 0 && (
              <span
                className="rounded-full bg-amber-100 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
                title={t(
                  'page.grading.papers.disputedTitle',
                  '双评两个模型给分分歧超阈值，请教师在复核台仲裁',
                )}
              >
                {tr('page.grading.papers.disputed', { n: paper.disputedQuestions?.length ?? 0 })}
              </span>
            )}
          </span>
        )}
      </h2>
    </>
  )
  const navButtons = (
    <>
      <button
        type="button"
        onClick={() => seqIndex > 0 && onNavigate(reviewablePapers[seqIndex - 1].id)}
        disabled={seqIndex <= 0}
        className={btnStyle('secondary')}
      >
        {t('page.grading.review.prev')}
      </button>
      <button
        type="button"
        onClick={() =>
          seqIndex < reviewablePapers.length - 1 && onNavigate(reviewablePapers[seqIndex + 1].id)
        }
        disabled={seqIndex >= reviewablePapers.length - 1}
        className={btnStyle('secondary')}
      >
        {t('page.grading.review.next')}
      </button>
      {onPrintMarks && (
        <button
          type="button"
          onClick={() => onPrintMarks(draftPaper)}
          disabled={printLoading}
          className={btnStyle('secondary')}
          title={t('page.grading.exportMarksTitle', '把卷面批注与得分导出为可打印 PDF')}
        >
          {printLoading
            ? t('page.grading.exportMarksLoading', '正在准备打印…')
            : t('page.grading.exportMarksOne', '导出痕迹')}
        </button>
      )}
    </>
  )
  const questionsBlock = (
    <>
      {task.rubric.map((q, i) => {
        const ai = paper.ai?.questions.find((a) => a.questionId === q.id)
        const effective = effectiveQuestionScore(draftPaper, q.id)
        const secondaryScore = paper.aiSecondary?.questions.find(
          (a) => a.questionId === q.id,
        )?.score
        const disputed = paper.disputedQuestions?.includes(q.id) ?? false
        const dual = paper.aiSecondary && ai !== undefined && secondaryScore !== undefined
        return (
          <div
            key={q.id}
            className={cn(
              'rounded-lg border p-3',
              disputed
                ? 'border-amber-300 bg-amber-50/50 dark:border-amber-500/40 dark:bg-amber-500/5'
                : 'border-gray-200 dark:border-white/10',
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">
                {i + 1}. {q.title}
                {/* 中/低置信题(涂色淡、字迹糊等): 逐题可见,不只影响排序 */}
                {(ai?.confidence === 'medium' || ai?.confidence === 'low') && (
                  <span
                    className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-px align-middle text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
                    title={t(
                      'page.grading.review.confidenceTitle',
                      'AI 对该题判定把握不高（涂色偏淡/字迹模糊/两评居中），请重点复核',
                    )}
                  >
                    {t('page.grading.review.confidenceBadge', '待斟酌')}
                  </span>
                )}
              </span>
              <span className="font-mono text-sm">
                <span className="text-gray-400">{effective ?? '—'}</span>
                <span className="text-xs text-gray-400">/{q.fullMark}</span>
              </span>
            </div>
            {dual && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="rounded bg-blue-50 px-1.5 py-px text-blue-600 dark:bg-blue-500/15 dark:text-blue-300">
                  {t('page.grading.review.dualPrimary', 'AI甲')} {ai?.score}
                </span>
                <span className="rounded bg-purple-50 px-1.5 py-px text-purple-600 dark:bg-purple-500/15 dark:text-purple-300">
                  {t('page.grading.review.dualSecondary', 'AI乙')} {secondaryScore}
                </span>
                {disputed ? (
                  <span className="rounded-full bg-amber-100 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                    {t('page.grading.review.dualDispute', '分歧，请仲裁')}
                  </span>
                ) : ai?.score === secondaryScore ? (
                  <span className="text-gray-400">
                    {t('page.grading.review.dualAgree', '两评一致')}
                  </span>
                ) : (
                  <span className="text-gray-400">
                    {t('page.grading.review.dualAveraged', '阈值内取均值')}
                  </span>
                )}
              </div>
            )}
            {ai?.evidence && (
              <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">{ai.evidence}</p>
            )}
            {ai?.comment && <p className="mt-1 text-xs text-blue-500">{ai.comment}</p>}
            {(ai?.deductions?.length ?? 0) > 0 && (
              <div className="mt-1.5 rounded-md bg-red-50/60 px-2 py-1 dark:bg-red-500/10">
                <p className="text-[11px] font-medium text-red-600 dark:text-red-300">
                  {t('page.grading.review.deductions', '扣分说明')}
                </p>
                <ul className="mt-0.5 space-y-0.5">
                  {(ai?.deductions ?? []).map((d, di) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 扣分项无稳定 id,顺序即身份
                    <li key={di} className="text-xs text-red-500 dark:text-red-300">
                      -{d.points} · {d.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(q.presetMarks?.length ?? 0) > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {(q.presetMarks ?? []).map((m, mi) => {
                  const on = (selectedMarks[q.id] ?? []).includes(mi)
                  const aiHit = (ai?.appliedMarks ?? []).includes(mi)
                  return (
                    <button
                      key={`${q.id}-${m.note}-${m.points}`}
                      type="button"
                      onClick={() => toggleMark(q.id, mi, q.fullMark, q.presetMarks)}
                      title={
                        aiHit
                          ? t('page.grading.review.markAiPicked')
                          : t('page.grading.review.markToggle')
                      }
                      className={cn(
                        'rounded px-1.5 py-0.5 text-xs',
                        // 手机上点到 40 像素高 (它不是 ea-btn, 没有兜底)
                        compact && 'min-h-10 px-3',
                        on
                          ? 'bg-blue-600 text-white'
                          : 'bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300',
                      )}
                    >
                      {m.points > 0 ? '+' : ''}
                      {m.points} {m.note}
                    </button>
                  )
                })}
              </div>
            )}
            {/* 手机上两个框上下各占一行: 并排时改分框只有 96 像素宽, 占位文字「改分（留空沿用 AI 分）」被截成「改分（」 */}
            <div className={compact ? 'mt-2 flex flex-col gap-2' : 'mt-2 flex items-center gap-2'}>
              <input
                type="number"
                min={0}
                max={q.fullMark}
                step={1}
                value={scoreEdits[q.id] ?? ''}
                onChange={(e) => setScoreEdits((prev) => ({ ...prev, [q.id]: e.target.value }))}
                placeholder={t('page.grading.review.aiScore')}
                aria-label={t('page.grading.review.override')}
                className={cn(INPUT_BASE, compact ? 'w-full' : 'w-24')}
              />
              <input
                type="text"
                value={commentEdits[q.id] ?? ''}
                onChange={(e) => setCommentEdits((prev) => ({ ...prev, [q.id]: e.target.value }))}
                placeholder={t('page.grading.review.overrideComment')}
                className={cn(INPUT_BASE, compact ? 'w-full' : 'flex-1')}
              />
            </div>
          </div>
        )
      })}
      <div>
        <span className="text-xs text-gray-500 dark:text-gray-400">
          {t('page.grading.review.overallComment')}
        </span>
        <textarea
          value={overall}
          onChange={(e) => setOverall(e.target.value)}
          rows={2}
          className={cn(INPUT_BASE, 'mt-1 w-full resize-y')}
        />
      </div>
    </>
  )
  // 底部: 生效总分 + 保存
  const bottomBar = (
    <div className="flex items-center justify-between border-t border-gray-200 px-4 py-3 dark:border-white/[0.06]">
      <span className="text-sm">
        {t('page.grading.review.effectiveTotal')}:{' '}
        <span className="font-mono font-semibold">
          {effectiveTotal ?? '—'}/{fullMarkTotal}
        </span>
      </span>
      <button
        type="button"
        onClick={() => void save()}
        disabled={saving}
        className={btnStyle('primary')}
      >
        {t('page.grading.review.save')}
      </button>
    </div>
  )
  // 边框与「不收缩」分开写: 卷面那一块放大时要 flex-1, 与 shrink-0 是打架的
  const blockBorder = 'border-b border-gray-200 dark:border-white/[0.06]'
  const headerBar = cn('shrink-0', blockBorder)
  // 只在紧凑布局里用: 「−」「+」「‹」「›」是一个字符的按钮, 不给最小宽度就只有 24 像素宽
  const toolBtn = cn(btnStyle('ghost'), '!px-2 !text-xs', 'min-w-10')
  if (compact) {
    const hasNext = seqIndex < reviewablePapers.length - 1
    // 一次只看一页: 这一页的批注框页下标改成 0 (PaperScanPages 按页下标对批注)
    const pageOverlays = paperMarkOverlays(draftPaper, task.rubric)
      .filter((o) => o.page === pageIdx)
      .map((o) => ({ ...o, page: 0 }))
    const pageUrl = imageUrls[pageIdx]
    return (
      <div className="flex h-full flex-col overflow-hidden">
        {/* 头部: 姓名与份数一行, 上一份 / 下一份 / 导出痕迹一行 (份数不再被按钮挤成「第 1…」) */}
        <div className={cn(headerBar, 'space-y-2 px-4 py-3')}>
          <div className="flex items-center gap-2">{headerTitle}</div>
          <div className="flex flex-wrap items-center gap-2">{navButtons}</div>
        </div>

        {/* 卷面: 工具条 + 图。只看卷面时占满, 否则占上半截 */}
        <div
          className={cn('flex min-h-0 flex-col', blockBorder, scanOnly ? 'flex-1' : 'shrink-0')}
          style={scanOnly ? undefined : { height: '46%' }}
        >
          <div
            data-testid="review-scan-toolbar"
            className="flex flex-wrap items-center gap-1 border-b border-gray-100 px-2 py-1 text-xs text-gray-500 dark:border-white/[0.06] dark:text-gray-400"
          >
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
              disabled={zoom <= 1}
              aria-label={t('page.grading.review.zoomOut', '缩小')}
              className={toolBtn}
            >
              −
            </button>
            <span className="w-10 text-center font-mono">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, z + 0.5))}
              disabled={zoom >= 3}
              aria-label={t('page.grading.review.zoomIn', '放大')}
              className={toolBtn}
            >
              +
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              disabled={zoom === 1}
              className={toolBtn}
            >
              {t('page.grading.review.zoomFit', '适应宽度')}
            </button>
            {imageUrls.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setPageIdx((i) => Math.max(0, i - 1))}
                  disabled={pageIdx <= 0}
                  aria-label={t('page.grading.review.prevPage', '上一页')}
                  className={toolBtn}
                >
                  ‹
                </button>
                <span className="whitespace-nowrap">
                  {tr('page.grading.review.pageNav', { n: pageIdx + 1, total: imageUrls.length })}
                </span>
                <button
                  type="button"
                  onClick={() => setPageIdx((i) => Math.min(imageUrls.length - 1, i + 1))}
                  disabled={pageIdx >= imageUrls.length - 1}
                  aria-label={t('page.grading.review.nextPage', '下一页')}
                  className={toolBtn}
                >
                  ›
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setScanOnly((on) => !on)}
              data-testid="review-scan-expand"
              aria-pressed={scanOnly}
              className={cn(toolBtn, 'ml-auto')}
            >
              {scanOnly
                ? t('page.grading.review.restoreScan', '回到给分')
                : t('page.grading.review.expandScan', '卷面放大')}
            </button>
          </div>
          <div
            data-testid="review-scan-pane"
            className="min-h-0 flex-1 overflow-auto overscroll-contain bg-gray-100 p-3 dark:bg-black/20"
          >
            {pageUrl ? (
              // 放大 = 把这一块撑宽, 图跟着变宽, 多出来的横向滚动
              <div style={{ width: `${zoom * 100}%`, minWidth: '100%' }}>
                <PaperScanPages imageUrls={[pageUrl]} overlays={pageOverlays} />
              </div>
            ) : (
              <p className="pt-8 text-center text-xs text-gray-400">
                {t('page.grading.review.loadingImage')}
              </p>
            )}
          </div>
        </div>

        {/* 逐题给分 (自己滚) + 固定在底部的总分与保存 */}
        {!scanOnly && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
              {questionsBlock}
            </div>
            <div
              data-testid="review-bottom-bar"
              className="flex shrink-0 items-center justify-between gap-2 border-t border-gray-200 px-4 py-2 dark:border-white/[0.06]"
            >
              <span className="text-sm">
                {t('page.grading.review.effectiveTotal')}:{' '}
                <span className="font-mono font-semibold">
                  {effectiveTotal ?? '—'}/{fullMarkTotal}
                </span>
              </span>
              {/* 标签不折行: 英文界面 390 宽时「Save review」曾被折成两行; 放不下的是左边的总分, 它折行 */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={saving}
                  className={cn(btnStyle('secondary'), 'shrink-0 whitespace-nowrap')}
                >
                  {t('page.grading.review.save')}
                </button>
                {hasNext && (
                  <button
                    type="button"
                    onClick={() => void saveAndNext()}
                    disabled={saving}
                    className={cn(btnStyle('primary'), 'shrink-0 whitespace-nowrap')}
                  >
                    {t('page.grading.review.saveAndNext', '保存并下一份')}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 头部: 学生 + 导航 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-4 py-3 dark:border-white/[0.06]">
        {headerTitle}
        {navButtons}
      </div>

      {/* 双栏主体(可拖动分栏,双击分隔条复位) */}
      <SplitPane storageKey="grading.reviewSplit" defaultRatio={0.5} className="flex-1">
        {/* 左: 扫描件 */}
        <div className="h-full overflow-y-auto bg-gray-100 p-3 dark:bg-black/20">
          {imageUrls.length === 0 ? (
            <p className="pt-8 text-center text-xs text-gray-400">
              {t('page.grading.review.loadingImage')}
            </p>
          ) : (
            <PaperScanPages
              imageUrls={imageUrls}
              overlays={paperMarkOverlays(draftPaper, task.rubric)}
            />
          )}
        </div>

        {/* 右: 逐题给分 */}
        <div className="flex h-full flex-col overflow-hidden">
          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">{questionsBlock}</div>
          {/* 底部: 生效总分 + 保存 */}
          {bottomBar}
        </div>
      </SplitPane>
    </div>
  )
}
