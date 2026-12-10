// =============================================================
// TaskCreateDialog — 新建批改任务(名称/学期/日期/班级/科目 + 量规)
// 创建即落草稿态;量规可留空后补(任务详情里继续编辑)。
// 任务类型分「考试卷 / 日常作业」: 日常作业不要求量规(留空时开批前 AI 拟定)、
// 不发布成绩、批改模式默认快改;考试卷一切照旧。
// =============================================================

import { currentSemester } from '@shared/academic-time'
import { cleanPresetMarks } from '@shared/grading-helpers'
import type {
  GradingStrategy,
  GradingStrictness,
  GradingTaskKind,
  RubricQuestion,
} from '@shared/types'
import { useState } from 'react'
import { Sheet } from '../../../components/Sheet'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { useT } from '../../../i18n'
import { btnStyle, CARD_BASE, INPUT_BASE } from '../../../lib/ui-utils'
import { ExtremeAiConfirmDialog, useExtremeStrategyGate } from './ExtremeAiConfirm'
import { RubricEditor } from './RubricEditor'

interface SubjectOption {
  id: string
  name: string
}

interface ClassOption {
  classId: string
  name: string
}

interface TaskCreateDialogProps {
  subjectOptions: SubjectOption[]
  classOptions: ClassOption[]
  saving: boolean
  onClose: () => void
  onCreate: (input: {
    name: string
    semester: string
    examDate?: string
    classId?: string
    className?: string
    subjectId?: string
    gradingMode?: GradingStrictness
    gradingStrategy?: GradingStrategy
    kind: GradingTaskKind
    homeworkBrief?: string
    rubric: RubricQuestion[]
  }) => Promise<boolean>
}

/** 两种任务类型的缺省批改模式: 日常作业量大、不发布成绩,默认快改 */
const DEFAULT_STRATEGY: Record<GradingTaskKind, GradingStrategy> = {
  exam: 'standard',
  homework: 'fast',
}

export function TaskCreateDialog({
  subjectOptions,
  classOptions,
  saving,
  onClose,
  onCreate,
}: TaskCreateDialogProps) {
  const { t } = useT()
  // 紧凑布局进全屏抽屉、长下拉各占一整行 (ADR 0024)
  const compact = useCompactLayout()
  const [name, setName] = useState('')
  const [semester, setSemester] = useState(currentSemester())
  const [examDate, setExamDate] = useState('')
  const [classId, setClassId] = useState('')
  const [subjectId, setSubjectId] = useState('')
  const [gradingMode, setGradingMode] = useState<GradingStrictness>('normal')
  const [gradingStrategy, setGradingStrategy] = useState<GradingStrategy>(DEFAULT_STRATEGY.exam)
  // 教师自己选过档位后,切任务类型不再替他改
  const [strategyTouched, setStrategyTouched] = useState(false)
  const extremeGate = useExtremeStrategyGate(gradingStrategy, setGradingStrategy)
  const [kind, setKind] = useState<GradingTaskKind>('exam')
  const [homeworkBrief, setHomeworkBrief] = useState('')
  const [rubric, setRubric] = useState<RubricQuestion[]>([])

  const canSave = name.trim().length > 0 && semester.trim().length > 0 && !saving

  const switchKind = (next: GradingTaskKind) => {
    setKind(next)
    if (!strategyTouched) setGradingStrategy(DEFAULT_STRATEGY[next])
  }

  const handleSave = async () => {
    if (!canSave) return
    const cls = classOptions.find((c) => c.classId === classId)
    const brief = homeworkBrief.trim()
    const ok = await onCreate({
      name: name.trim(),
      semester: semester.trim(),
      examDate: examDate || undefined,
      classId: cls?.classId,
      className: cls?.name,
      subjectId: subjectId || undefined,
      gradingMode,
      gradingStrategy,
      kind,
      // 切回考试卷后不留作业要求
      homeworkBrief: kind === 'homework' && brief.length > 0 ? brief : undefined,
      rubric: rubric
        .filter((q) => q.title.trim().length > 0 && q.fullMark > 0)
        .map((q, i) => ({ ...q, order: i + 1, presetMarks: cleanPresetMarks(q.presetMarks) })),
    })
    if (ok) onClose()
  }

  const labelCls = 'text-xs font-medium text-gray-500 dark:text-gray-400'
  // 紧凑布局下这四个下拉各占一整行: 两列排时文字被截成「全校名单（不…」、说明挤成窄条
  const fullRow = compact ? 'col-span-2' : undefined

  const form = (
    <>
      {/* 只有表单区滚动: 日常作业比考试卷多一块「作业要求」,常见窗口高度下整块滚会把「创建」顶出可视区 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        <div className="space-y-3">
          <div>
            <label className={labelCls} htmlFor="grading-task-name">
              {t('page.grading.task.name')} *
            </label>
            <input
              id="grading-task-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('page.grading.create.namePlaceholder')}
              className={`${INPUT_BASE} mt-1 w-full`}
            />
          </div>
          <div>
            <span className={labelCls} id="grading-task-kind-label">
              {t('page.grading.kind.label', '任务类型')}
            </span>
            <div
              role="radiogroup"
              aria-labelledby="grading-task-kind-label"
              className="mt-1 grid grid-cols-2 gap-2"
            >
              {(['exam', 'homework'] as const).map((option) => (
                <label
                  key={option}
                  className={`flex cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                    kind === option
                      ? 'border-blue-300 bg-blue-50 font-medium text-blue-800 dark:border-blue-500/50 dark:bg-blue-500/15 dark:text-blue-200'
                      : 'border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <input
                    type="radio"
                    name="grading-task-kind"
                    value={option}
                    checked={kind === option}
                    onChange={() => switchKind(option)}
                    className="h-4 w-4 accent-blue-600"
                  />
                  {option === 'exam'
                    ? t('page.grading.kind.exam', '考试卷')
                    : t('page.grading.kind.homework', '日常作业')}
                </label>
              ))}
            </div>
            {kind === 'homework' && (
              <p className="mt-1 text-[11px] leading-4 text-gray-600 dark:text-gray-400">
                {t(
                  'page.grading.kind.homeworkHint',
                  '不用录量规：开始批改时 AI 会从学生作业自己拟定题目与判定要点；只出作业汇总，不发布成绩',
                )}
              </p>
            )}
          </div>
          {kind === 'homework' && (
            <div>
              <label className={labelCls} htmlFor="grading-task-brief">
                {t('page.grading.kind.briefLabel', '作业要求（选填）')}
              </label>
              <textarea
                id="grading-task-brief"
                value={homeworkBrief}
                onChange={(e) => setHomeworkBrief(e.target.value)}
                placeholder={t(
                  'page.grading.kind.briefPlaceholder',
                  '如：课本第 42 页 1–8 题；计算题要写过程',
                )}
                rows={2}
                maxLength={500}
                className={`${INPUT_BASE} mt-1 w-full resize-y`}
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls} htmlFor="grading-task-semester">
                {t('page.grading.task.semester')} *
              </label>
              <input
                id="grading-task-semester"
                type="text"
                value={semester}
                onChange={(e) => setSemester(e.target.value)}
                className={`${INPUT_BASE} mt-1 w-full`}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="grading-task-date">
                {kind === 'homework'
                  ? t('page.grading.kind.homeworkDate', '作业日期')
                  : t('page.grading.task.date')}
              </label>
              <input
                id="grading-task-date"
                type="date"
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                className={`${INPUT_BASE} mt-1 w-full`}
              />
            </div>
            <div className={fullRow}>
              <label className={labelCls} htmlFor="grading-task-class">
                {t('page.grading.task.class')}
              </label>
              <select
                id="grading-task-class"
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                title={t(
                  'page.grading.task.classScopeTitle',
                  '试卷归属与姓名识别默认只用该班级在读学生；不选则用全校名单',
                )}
                className={`${INPUT_BASE} mt-1 w-full`}
              >
                <option value="">{t('page.grading.task.classAll', '不选（全校名单）')}</option>
                {classOptions.map((c) => (
                  <option key={c.classId} value={c.classId}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className={fullRow}>
              <label className={labelCls} htmlFor="grading-task-subject">
                {t('page.grading.task.subject')}
              </label>
              <select
                id="grading-task-subject"
                value={subjectId}
                onChange={(e) => setSubjectId(e.target.value)}
                className={`${INPUT_BASE} mt-1 w-full`}
              >
                <option value="">{t('page.grading.task.noSubject')}</option>
                {subjectOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className={fullRow}>
              <label className={labelCls} htmlFor="grading-task-mode">
                {t('page.grading.mode.label', '批改口径')}
              </label>
              <select
                id="grading-task-mode"
                value={gradingMode}
                onChange={(e) => setGradingMode(e.target.value as GradingStrictness)}
                title={t('page.grading.mode.title', '给分松紧口径，影响 AI 批改的扣分尺度')}
                className={`${INPUT_BASE} mt-1 w-full`}
              >
                <option value="normal">{t('page.grading.mode.normal', '正常')}</option>
                <option value="strict">{t('page.grading.mode.strict', '严格')}</option>
                <option value="lenient">{t('page.grading.mode.lenient', '宽松')}</option>
              </select>
              <p className="mt-1 text-[11px] leading-4 text-gray-400">
                {t(
                  'page.grading.mode.hint',
                  '严格=按步扣分不放过瑕疵；宽松=思路对小瑕疵少扣；随时可改，重改生效',
                )}
              </p>
            </div>
            <div className={fullRow}>
              <label className={labelCls} htmlFor="grading-task-strategy">
                {t('page.grading.strategy.label', '批改模式')}
              </label>
              <select
                id="grading-task-strategy"
                value={gradingStrategy}
                onChange={(e) => {
                  setStrategyTouched(true)
                  extremeGate.requestChange(e.target.value as GradingStrategy)
                }}
                title={t(
                  'page.grading.strategy.title',
                  '批改流程档位：调用次数与准确率的权衡；改动后对之后的批改/重改生效',
                )}
                className={`${INPUT_BASE} mt-1 w-full`}
              >
                <option value="fast">{t('page.grading.strategy.fast', '快改 · 整卷一次')}</option>
                <option value="standard">
                  {t('page.grading.strategy.standard', '标准 · 分题细改+复验')}
                </option>
                <option value="dual">
                  {t('page.grading.strategy.dual', '双评 · 双AI独立批改')}
                </option>
                <option value="extreme">
                  {t('page.grading.strategy.extreme', '极致 AI 模式 · 纯视觉+双子核验')}
                </option>
              </select>
              <p className="mt-1 text-[11px] leading-4 text-gray-400">
                {t(
                  'page.grading.strategy.hint',
                  '快改=整卷一次调用最快最省；标准=逐题定位裁剪+条件复验，准确率优先；双评=两个视觉模型独立批改，阈值内取均值、分歧题交老师仲裁（需在「模型」页的「批改作业模型」里配置第二模型）；极致 AI=全程靠视觉模型自行批改并排版打印 PDF，派出两个子代理对齐核验，全部通过才给分，不通过则重裁并由一个子代理仲裁。上下文 20 万 tokens 并自动压缩。此模式消耗大量 token、费用明显高于其他模式，选用时需确认。',
                )}
              </p>
            </div>
          </div>
          <div>
            <span className={labelCls}>
              {kind === 'homework'
                ? t('page.grading.kind.rubricOptional', '评分标准（可不填）')
                : t('page.grading.rubric.title')}
            </span>
            {kind === 'homework' && (
              <p className="mt-1 text-[11px] leading-4 text-gray-600 dark:text-gray-400">
                {t(
                  'page.grading.rubric.optionalHint',
                  '留空即可：开始批改时 AI 会从学生作业拟定题目与判定要点，批完后可以改',
                )}
              </p>
            )}
            <div className="mt-1.5">
              <RubricEditor value={rubric} onChange={setRubric} />
            </div>
          </div>
        </div>
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-gray-200/70 px-5 py-4 dark:border-white/[0.06]">
        <button type="button" onClick={onClose} className={btnStyle('secondary')}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={!canSave}
          className={btnStyle('primary')}
        >
          {t('page.grading.create.save')}
        </button>
      </div>
    </>
  )
  const confirmDialog = (
    <ExtremeAiConfirmDialog
      open={extremeGate.confirmOpen}
      onConfirm={extremeGate.onConfirm}
      onCancel={extremeGate.onCancel}
    />
  )

  // 紧凑布局进全屏抽屉: 居中弹层在手机上只有 358 像素宽, 表单挤作一团 (ADR 0024)
  if (compact) {
    return (
      <>
        <Sheet
          open
          title={t('page.grading.create.title')}
          onClose={onClose}
          scroll={false}
          testId="grading-create-sheet"
        >
          <div className="flex min-h-0 flex-1 flex-col">{form}</div>
        </Sheet>
        {confirmDialog}
      </>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={`${CARD_BASE} shadow-xl flex max-h-[85vh] w-[34rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden`}
      >
        <h2 className="px-5 pt-5 pb-4 text-sm font-semibold">{t('page.grading.create.title')}</h2>
        {form}
      </div>
      {confirmDialog}
    </div>
  )
}
