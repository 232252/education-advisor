// =============================================================
// AutopilotDialog — 「完全交给 AI」弹层
// 教师只要选作业(文件或文件夹)、说是什么(考试卷/日常作业);任务名、批改模式都有缺省值。
// 建任务 → 评分标准 → 导入 → 认人 → 开批由主进程一条编排完成(ADR 0021):
//   - 输入有问题(任务没建): 留在表单, 错误显示在弹层里(弹层盖在页面反馈条上面);
//   - 建好任务之后某一步没走完: 说明停在哪一步、原因, 一键打开那个任务;
//   - 走完了: 告诉教师导入多少、认出多少;批完的汇报到了就换成结果卡。
//   - 整理期间点「在后台继续」把弹层关了: 回执改送通知中心(弹层已经不在, 没别的地方说)。
// 极致 AI 模式的费用确认用页面自己的确认框(ExtremeAiConfirm), 确认过才告诉主进程「页面上已确认」。
// 「选文件夹」看的是这台机器有没有 native-device 能力, 不是「走没走 Web 桥」: 桌面主窗口也走
// Web 桥(选文件照旧是本机文件框 + 上传), 但它是本机, 能弹系统的选文件夹框; 手机与局域网浏览器没有。
// =============================================================

import type { GradingAutopilotOutcome, GradingAutopilotRequest } from '@shared/api/grading'
import { SAMPLE_PICK_EXTENSIONS } from '@shared/grading-helpers'
import { PAPER_IMPORT_EXTENSIONS } from '@shared/image-formats'
import type { GradingStrategy, GradingTaskKind } from '@shared/types'
import { useEffect, useMemo, useRef, useState } from 'react'
import { tr, useT } from '../../../i18n'
import { type PickedFileRef, pickFileRefs, pickFolder } from '../../../lib/dialog'
import {
  autopilotReceiptNotification,
  gradingAttentionLines,
  gradingCompletionNotification,
} from '../../../lib/grading-completion-text'
import { isWebUiRuntime } from '../../../lib/runtime-env'
import { btnStyle, CARD_BASE, cn, INPUT_BASE } from '../../../lib/ui-utils'
import { useWebUiCapability } from '../../../lib/use-web-ui-capability'
import { useGradingCompletionStore } from '../../../stores/gradingCompletionStore'
import { useNotificationStore } from '../../../stores/notificationStore'
import type { AutopilotRunResult } from '../hooks/useGradingData'
import { COMPLETION_TONE_CLS } from './CompletionCard'
import { ExtremeAiConfirmDialog, useExtremeStrategyGate } from './ExtremeAiConfirm'

interface ClassOption {
  classId: string
  name: string
}

interface AutopilotDialogProps {
  classOptions: ClassOption[]
  /** 页面的 busy: 编排在跑(建任务、认标准、导入、认人)期间为真 */
  running: boolean
  onClose: () => void
  onRun: (input: GradingAutopilotRequest) => Promise<AutopilotRunResult>
  /** 打开任务详情(页面上选中它) */
  onOpenTask: (taskId: string) => void
}

/** 两种任务类型的缺省批改模式与缺省任务名(与新建任务同口径) */
const DEFAULT_STRATEGY: Record<GradingTaskKind, GradingStrategy> = {
  exam: 'standard',
  homework: 'fast',
}

const STAGE_KEYS = {
  rubric: 'page.grading.autopilot.stage.rubric',
  import: 'page.grading.autopilot.stage.import',
  identify: 'page.grading.autopilot.stage.identify',
  run: 'page.grading.autopilot.stage.run',
} as const

const STAGE_ADVICE_KEYS = {
  rubric: 'page.grading.autopilot.advice.rubric',
  import: 'page.grading.autopilot.advice.import',
  identify: 'page.grading.autopilot.advice.identify',
  run: 'page.grading.autopilot.advice.run',
} as const

/** 与试卷导入是同一份清单(手机原图 heic、扫描件 tif 导入时转成 JPEG) */
const HOMEWORK_FILTERS = [{ name: 'Homework', extensions: [...PAPER_IMPORT_EXTENSIONS] }]
const SAMPLE_FILTERS = [{ name: 'Sample papers', extensions: [...SAMPLE_PICK_EXTENSIONS] }]

function monthDay(): string {
  const now = new Date()
  return tr(
    'page.grading.autopilot.monthDay',
    { m: now.getMonth() + 1, d: now.getDate() },
    '{m}月{d}日',
  )
}

function defaultName(kind: GradingTaskKind): string {
  const date = monthDay()
  return kind === 'homework'
    ? tr('page.grading.autopilot.defaultNameHomework', { date }, '{date} 日常作业')
    : tr('page.grading.autopilot.defaultNameExam', { date }, '{date} 考试批改')
}

type Phase = 'form' | 'running' | 'started' | 'stopped'

export function AutopilotDialog({
  classOptions,
  running,
  onClose,
  onRun,
  onOpenTask,
}: AutopilotDialogProps) {
  const { t } = useT()
  const [phase, setPhase] = useState<Phase>('form')
  const [kind, setKind] = useState<GradingTaskKind>('exam')
  const [name, setName] = useState(defaultName('exam'))
  // 教师改过任务名后,切任务类型不再替他改名
  const [nameTouched, setNameTouched] = useState(false)
  // 逐个选出来的文件引用(pickFileRefs): 桌面给路径, 走 Web 桥(桌面主窗口也是)给上传得到的 fileId
  const [homeworkFiles, setHomeworkFiles] = useState<PickedFileRef[]>([])
  const [folder, setFolder] = useState<string | null>(null)
  // 能不能选文件夹: 能力位是连上网关之后才宣告的, 没到之前先不显示, 到了再出现
  const nativeDevice = useWebUiCapability('native-device')
  const canPickFolder = !isWebUiRuntime() || nativeDevice
  const [sampleFiles, setSampleFiles] = useState<PickedFileRef[]>([])
  const [classId, setClassId] = useState('')
  const [gradingStrategy, setGradingStrategy] = useState<GradingStrategy>(DEFAULT_STRATEGY.exam)
  const [strategyTouched, setStrategyTouched] = useState(false)
  const extremeGate = useExtremeStrategyGate(gradingStrategy, setGradingStrategy)
  const [homeworkBrief, setHomeworkBrief] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<GradingAutopilotOutcome | null>(null)

  // 回执回来时弹层还在不在: 「在后台继续」之后它已经卸载, 回执只能改送通知中心
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // 走完之后弹层还开着: 这个任务的批完汇报到了就换成结果卡
  const taskId = phase === 'started' && outcome?.ok ? outcome.taskId : null
  const completion = useGradingCompletionStore((s) => (taskId ? s.completions[taskId] : undefined))
  const completionNote = completion ? gradingCompletionNotification(completion) : null
  const completionLines = completion ? gradingAttentionLines(completion.attention) : []

  // 正在跑时不许改表单; 弹层刚打开时任务还没建, 换一次弹层就是一次新的
  const locked = phase !== 'form' || running

  const switchKind = (next: GradingTaskKind) => {
    setKind(next)
    if (!strategyTouched) setGradingStrategy(DEFAULT_STRATEGY[next])
    if (!nameTouched) setName(defaultName(next))
    setFailure(null)
  }

  const pickHomeworkFiles = async () => {
    const picked = await pickFileRefs({ filters: HOMEWORK_FILTERS, properties: ['openFile'] })
    if (picked.length === 0) return
    setHomeworkFiles(picked)
    setFailure(null)
  }
  const pickHomeworkFolder = async () => {
    const picked = await pickFolder({
      title: t('page.grading.autopilot.pickFolderTitle', '选装着作业的文件夹'),
    })
    if (!picked) return
    setFolder(picked)
    setFailure(null)
  }
  const pickSamples = async () => {
    const picked = await pickFileRefs({ filters: SAMPLE_FILTERS, properties: ['openFile'] })
    if (picked.length === 0) return
    setSampleFiles(picked)
    setFailure(null)
  }

  const homeworkSummary = useMemo(() => {
    const parts: string[] = []
    if (folder)
      parts.push(
        tr(
          'page.grading.autopilot.pickedFolder',
          {},
          '已选文件夹（里面的作业都会按文件名顺序导入）',
        ),
      )
    if (homeworkFiles.length > 0) {
      parts.push(
        tr('page.grading.autopilot.pickedFiles', { n: homeworkFiles.length }, '已选 {n} 个文件'),
      )
    }
    return parts.length > 0
      ? parts.join('；')
      : t(
          'page.grading.autopilot.homeworkHint',
          '选照片、PDF 或 zip；在电脑上也可以直接选整个文件夹',
        )
  }, [folder, homeworkFiles.length, t])

  const canSubmit = phase === 'form' && !running

  const submit = async () => {
    if (!canSubmit) return
    // 能在页面上说清楚的输入问题不劳主进程跑一趟
    if (name.trim().length === 0) {
      setFailure(t('page.grading.autopilot.needName', '请先给这次批改起个名字'))
      return
    }
    if (folder === null && homeworkFiles.length === 0) {
      setFailure(t('page.grading.autopilot.needHomework', '请先选择学生作业'))
      return
    }
    if (kind === 'exam' && sampleFiles.length === 0) {
      setFailure(
        t('page.grading.autopilot.needSample', '考试卷需要原卷或答案卷；日常作业才可以不给'),
      )
      return
    }
    const cls = classOptions.find((c) => c.classId === classId)
    const brief = homeworkBrief.trim()
    setPhase('running')
    const result = await onRun({
      name: name.trim(),
      kind,
      homeworkBrief: kind === 'homework' && brief.length > 0 ? brief : undefined,
      sampleRefs: sampleFiles,
      // 文件夹只能在能弹系统选文件夹框的机器上选出来, 所以它就是主机路径
      homeworkRefs: [...(folder ? [{ path: folder }] : []), ...homeworkFiles],
      className: cls?.name,
      gradingStrategy,
      // 走到极致档位只能是在这个弹层的费用确认框里点过「确认启用」
      extremeConfirmed: gradingStrategy === 'extreme',
    })
    if (!alive.current) {
      // 弹层已经关了(「在后台继续」): 没建成、停在半路、没开始批改都要有人知道
      useNotificationStore.getState().push({
        source: 'grading',
        ...autopilotReceiptNotification(result, name.trim(), (stage) => t(STAGE_KEYS[stage])),
      })
      return
    }
    if (result.status === 'failed') {
      // 任务没建: 留在表单让教师改
      setFailure(result.error)
      setPhase('form')
      return
    }
    setOutcome(result.outcome)
    setPhase(result.outcome.ok ? 'started' : 'stopped')
  }

  const openTask = (id: string) => {
    onOpenTask(id)
    onClose()
  }

  const labelCls = 'text-xs font-medium text-gray-500 dark:text-gray-400'
  const failureCls =
    'rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onMouseDown={(e) => {
        // 正在跑时点遮罩不关: 关了也停不下来, 留着看得到停在哪一步
        if (e.target === e.currentTarget && phase === 'form' && !running) onClose()
      }}
    >
      <div
        className={`${CARD_BASE} shadow-xl flex max-h-[85vh] w-[34rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden`}
        role="dialog"
        aria-label={t('page.grading.autopilot.title', '完全交给 AI')}
      >
        {phase === 'form' && (
          <>
            <h2 className="px-5 pt-5 pb-1 text-sm font-semibold">
              {t('page.grading.autopilot.title', '完全交给 AI')}
            </h2>
            <p className="px-5 pb-3 text-xs text-gray-600 dark:text-gray-400">
              {t(
                'page.grading.autopilot.intro',
                '选好作业，AI 来建任务、认题目和评分标准、认卷面姓名、开始批改；批完了通知你。',
              )}
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              <div className="space-y-3">
                <div>
                  <span className={labelCls}>
                    {t('page.grading.autopilot.homeworkLabel', '学生作业')} *
                  </span>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void pickHomeworkFiles()}
                      disabled={locked}
                      className={btnStyle('secondary')}
                    >
                      {t('page.grading.autopilot.pickFiles', '选择文件')}
                    </button>
                    {/* 手机与局域网浏览器上没有选文件夹这回事 */}
                    {canPickFolder && (
                      <button
                        type="button"
                        onClick={() => void pickHomeworkFolder()}
                        disabled={locked}
                        className={btnStyle('secondary')}
                      >
                        {t('page.grading.autopilot.pickFolder', '选文件夹')}
                      </button>
                    )}
                  </div>
                  <p
                    className="mt-1 break-words text-[11px] leading-4 text-gray-600 dark:text-gray-400"
                    data-testid="autopilot-homework-summary"
                  >
                    {homeworkSummary}
                  </p>
                </div>
                <div>
                  <span className={labelCls} id="autopilot-kind-label">
                    {t('page.grading.kind.label', '任务类型')}
                  </span>
                  <div
                    role="radiogroup"
                    aria-labelledby="autopilot-kind-label"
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
                          name="autopilot-task-kind"
                          value={option}
                          checked={kind === option}
                          onChange={() => switchKind(option)}
                          disabled={locked}
                          className="h-4 w-4 accent-blue-600"
                        />
                        {option === 'exam'
                          ? t('page.grading.kind.exam', '考试卷')
                          : t('page.grading.kind.homework', '日常作业')}
                      </label>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] leading-4 text-gray-600 dark:text-gray-400">
                    {kind === 'homework'
                      ? t(
                          'page.grading.autopilot.homeworkKindHint',
                          '练习册、课本作业这类：不用原卷，AI 从学生作业自己拟定标准；只出作业汇总，不发布成绩',
                        )
                      : t(
                          'page.grading.autopilot.examKindHint',
                          '有原卷或答案卷的考试、测验：AI 从原卷认题目和评分标准，批完发布成绩',
                        )}
                  </p>
                </div>
                <div>
                  <span className={labelCls}>
                    {kind === 'homework'
                      ? t(
                          'page.grading.autopilot.sampleOptional',
                          '原卷 / 答案卷（日常作业可不选）',
                        )
                      : `${t('page.grading.autopilot.sampleLabel', '原卷 / 答案卷')} *`}
                  </span>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void pickSamples()}
                      disabled={locked}
                      className={btnStyle('secondary')}
                    >
                      {t('page.grading.autopilot.pickSample', '选择原卷')}
                    </button>
                    {sampleFiles.length > 0 && (
                      <span
                        className="text-[11px] text-gray-600 dark:text-gray-400"
                        data-testid="autopilot-sample-summary"
                      >
                        {tr(
                          'page.grading.autopilot.pickedFiles',
                          { n: sampleFiles.length },
                          '已选 {n} 个文件',
                        )}
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <label className={labelCls} htmlFor="autopilot-name">
                    {t('page.grading.task.name')} *
                  </label>
                  <input
                    id="autopilot-name"
                    type="text"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value)
                      setNameTouched(true)
                    }}
                    disabled={locked}
                    className={`${INPUT_BASE} mt-1 w-full`}
                  />
                </div>
                {/* 窄屏下两个下拉各占一行: 并排时文字被截成「全校名单（不选…」「标准 · 分题细改…」 */}
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <label className={labelCls} htmlFor="autopilot-class">
                      {t('page.grading.task.class')}
                    </label>
                    <select
                      id="autopilot-class"
                      value={classId}
                      onChange={(e) => setClassId(e.target.value)}
                      disabled={locked}
                      title={t(
                        'page.grading.task.classScopeTitle',
                        '试卷归属与姓名识别默认只用该班级在读学生；不选则用全校名单',
                      )}
                      className={`${INPUT_BASE} mt-1 w-full`}
                    >
                      <option value="">
                        {t('page.grading.task.classAll', '不选（全校名单）')}
                      </option>
                      {classOptions.map((c) => (
                        <option key={c.classId} value={c.classId}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="autopilot-strategy">
                      {t('page.grading.strategy.label', '批改模式')}
                    </label>
                    <select
                      id="autopilot-strategy"
                      value={gradingStrategy}
                      onChange={(e) => {
                        setStrategyTouched(true)
                        extremeGate.requestChange(e.target.value as GradingStrategy)
                      }}
                      disabled={locked}
                      className={`${INPUT_BASE} mt-1 w-full`}
                    >
                      <option value="fast">
                        {t('page.grading.strategy.fast', '快改 · 整卷一次')}
                      </option>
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
                  </div>
                </div>
                {kind === 'homework' && (
                  <div>
                    <label className={labelCls} htmlFor="autopilot-brief">
                      {t('page.grading.kind.briefLabel', '作业要求（选填）')}
                    </label>
                    <textarea
                      id="autopilot-brief"
                      value={homeworkBrief}
                      onChange={(e) => setHomeworkBrief(e.target.value)}
                      placeholder={t(
                        'page.grading.kind.briefPlaceholder',
                        '如：课本第 42 页 1–8 题；计算题要写过程',
                      )}
                      rows={2}
                      maxLength={500}
                      disabled={locked}
                      className={`${INPUT_BASE} mt-1 w-full resize-y`}
                    />
                  </div>
                )}
                {failure && (
                  <p role="alert" className={failureCls} data-testid="autopilot-failure">
                    {failure}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-gray-200/70 px-5 py-4 dark:border-white/[0.06]">
              <button
                type="button"
                onClick={onClose}
                disabled={running}
                className={btnStyle('secondary')}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={!canSubmit}
                className={btnStyle('primary')}
              >
                {running
                  ? t('page.grading.autopilot.submitting', '正在交给 AI…')
                  : t('page.grading.autopilot.submit', '开始')}
              </button>
            </div>
          </>
        )}

        {phase === 'running' && (
          <div className="px-5 py-8 text-center" data-testid="autopilot-running">
            <h2 className="text-sm font-semibold">
              {t('page.grading.autopilot.runningTitle', '正在整理试卷…')}
            </h2>
            <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
              {t(
                'page.grading.autopilot.runningHint',
                'AI 在认题目和评分标准、导入作业、认卷面姓名。作业多时要等几分钟，可以先去干别的；有情况会通知你。',
              )}
            </p>
            <div className="mt-4">
              <button type="button" onClick={onClose} className={btnStyle('secondary')}>
                {t('page.grading.autopilot.runInBackground', '在后台继续')}
              </button>
            </div>
          </div>
        )}

        {phase === 'stopped' && outcome && !outcome.ok && (
          <div className="flex min-h-0 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
              <h2 className="text-sm font-semibold">
                {t('page.grading.autopilot.stoppedTitle', '任务建好了，但有一步没走完')}
              </h2>
              <p className="mt-2 text-xs text-gray-700 dark:text-gray-300">
                {tr(
                  'page.grading.autopilot.stoppedAt',
                  { stage: t(STAGE_KEYS[outcome.stage]) },
                  '停在：{stage}',
                )}
              </p>
              <p
                role="alert"
                className={`${failureCls} mt-2 break-words`}
                data-testid="autopilot-stopped-error"
              >
                {outcome.error}
              </p>
              <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
                {t(STAGE_ADVICE_KEYS[outcome.stage])}
              </p>
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-gray-200/70 px-5 py-4 dark:border-white/[0.06]">
              <button type="button" onClick={onClose} className={btnStyle('secondary')}>
                {t('common.close')}
              </button>
              <button
                type="button"
                onClick={() => openTask(outcome.taskId)}
                className={btnStyle('primary')}
                data-testid="autopilot-open-task"
              >
                {t('page.grading.autopilot.openTask', '打开任务')}
              </button>
            </div>
          </div>
        )}

        {phase === 'started' && outcome?.ok && (
          <div className="flex min-h-0 flex-col">
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-5">
              {completion && completionNote ? (
                <div
                  className={cn(
                    'rounded-lg border px-3 py-2 text-xs',
                    COMPLETION_TONE_CLS[completionNote.level],
                  )}
                  data-testid="autopilot-result"
                >
                  <p className="font-medium">{completionNote.title}</p>
                  {completionLines.length > 0 && (
                    <ul className="mt-2 list-disc space-y-1 pl-4">
                      {completionLines.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  )}
                  {completion.summary && (
                    <p className="mt-2 whitespace-pre-wrap break-words text-gray-700 dark:text-gray-300">
                      {completion.summary}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <h2 className="text-sm font-semibold">
                    {outcome.gradingStarted
                      ? t('page.grading.autopilot.startedTitle', '已经开始批改')
                      : t('page.grading.autopilot.createdTitle', '任务已经建好')}
                  </h2>
                  <p
                    className="text-xs text-gray-700 dark:text-gray-300"
                    data-testid="autopilot-started-summary"
                  >
                    {outcome.gradingStarted
                      ? tr(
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
                          : '')
                      : t(
                          'page.grading.autopilot.notStartedHint',
                          '还没开始批改：打开任务，归组好试卷后点「开始 AI 批改」',
                        )}
                  </p>
                  {outcome.gradingStarted && (
                    <p className="text-xs text-gray-600 dark:text-gray-400">
                      {outcome.kind === 'homework'
                        ? t(
                            'page.grading.autopilot.completionNoteHomework',
                            '批完会通知你：出作业汇总和讲评建议，不发布成绩。可以先去干别的，批改在后台继续。',
                          )
                        : t(
                            'page.grading.autopilot.completionNote',
                            '批完会通知你。有需要你看的卷时，任务停在待复核、先不发布成绩；全都批好才自动发布。可以先去干别的，批改在后台继续。',
                          )}
                    </p>
                  )}
                </>
              )}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-gray-200/70 px-5 py-4 dark:border-white/[0.06]">
              <button type="button" onClick={onClose} className={btnStyle('secondary')}>
                {t('common.close')}
              </button>
              <button
                type="button"
                onClick={() => openTask(outcome.taskId)}
                className={btnStyle('primary')}
                data-testid="autopilot-open-task"
              >
                {t('page.grading.autopilot.openTask', '打开任务')}
              </button>
            </div>
          </div>
        )}
      </div>
      <ExtremeAiConfirmDialog
        open={extremeGate.confirmOpen}
        onConfirm={extremeGate.onConfirm}
        onCancel={extremeGate.onCancel}
      />
    </div>
  )
}
