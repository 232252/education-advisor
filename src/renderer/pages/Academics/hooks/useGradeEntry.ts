// =============================================================
// useGradeEntry — 成绩录入 Tab 全部状态与 handlers
//
// 从 GradeEntryTab 原样搬迁:模式切换/考试选择/已有成绩加载与回填/
// 快速建考试/保存时考试自动解析创建/AI 流式解析。
// 纯逻辑(记录构建、AI 文本解析等)位于 ../lib/grade-entry.ts。
//
// R95 修复保留:AI 流式超时定时器在卸载时清理;
// R112 修复保留:流订阅 unsub 在卸载时立即取消,避免监听器泄漏。
// =============================================================

import { currentSemester } from '@shared/academic-time'
import type {
  EAAStudent,
  ExamDef,
  ExamType,
  GradeEntryMode,
  GradeRecord,
  SubjectDef,
} from '@shared/types'
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { tr, useT } from '../../../i18n'
import { sortByDateDesc } from '../../../lib/academics'
import { errText, getAPI, getErrorMessage } from '../../../lib/ipc-client'
import { todayISO } from '../../../lib/ui-utils'
import { useChatStore } from '../../../stores/chat/store'
import { toast } from '../../../stores/toastStore'
import {
  buildAIGradeSystemPrompt,
  buildAllSaveRecords,
  buildAllScores,
  buildScoresFromClassGrades,
  buildSingleSaveRecords,
  buildSingleScores,
  getActiveStudentNames,
  mergeKeepingDirty,
  parseAIGradesText,
  type ScoreEntry,
} from '../lib/grade-entry'

interface UseGradeEntryArgs {
  studentName: string
  students: EAAStudent[]
  subjects: SubjectDef[]
  subjectMap: Record<string, SubjectDef>
  exams: ExamDef[]
  currentGrades: GradeRecord[]
  onSaved: () => void
  onExamCreated: () => void
}

export function useGradeEntry({
  studentName,
  students,
  subjects,
  subjectMap,
  exams,
  currentGrades,
  onSaved,
  onExamCreated,
}: UseGradeEntryArgs) {
  const { t } = useT()
  const [mode, setMode] = useState<GradeEntryMode>('single-subject')
  const [selectedExamId, setSelectedExamId] = useState<string>('')
  const [examNameInput, setExamNameInput] = useState<string>('')
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('')
  const [entryStudentName, setEntryStudentName] = useState<string>(studentName)
  const [saving, setSaving] = useState(false)
  // 快速建考试
  const [showQuickCreate, setShowQuickCreate] = useState(false)
  const [quickName, setQuickName] = useState('')
  const [quickType, setQuickType] = useState<ExamType>('monthly')
  const [quickDate, setQuickDate] = useState('')
  const [quickCreating, setQuickCreating] = useState(false)
  // AI 智能录入
  const [showAIEntry, setShowAIEntry] = useState(false)
  const [aiInputText, setAiInputText] = useState('')
  const [aiParsing, setAiParsing] = useState(false)
  const [aiProgress, setAiProgress] = useState('')
  const currentProvider = useChatStore((s) => s.currentProvider)
  const currentModel = useChatStore((s) => s.currentModel)

  // 单科录入: 学生 → 分数/排名
  const [singleScores, setSingleScores] = useState<Record<string, ScoreEntry>>({})
  // 全科录入: 科目 → 分数/排名
  const [allScores, setAllScores] = useState<Record<string, ScoreEntry>>({})

  const sortedExams = useMemo(() => sortByDateDesc(exams), [exams])

  // R95 修复: 跟踪 AI 流式超时定时器,组件卸载时清理,避免 30s 后调用已卸载组件的 setState
  const aiStreamTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // R112 修复: 同样跟踪 unsub 函数,组件卸载时立即取消订阅,避免 IPC_AI_CHAT_STREAM 监听器泄漏
  const aiStreamUnsubRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    return () => {
      if (aiStreamTimerRef.current) {
        clearTimeout(aiStreamTimerRef.current)
        aiStreamTimerRef.current = null
      }
      // 卸载时立即取消订阅,不等 30s 超时
      if (aiStreamUnsubRef.current) {
        aiStreamUnsubRef.current()
        aiStreamUnsubRef.current = null
      }
    }
  }, [])

  // 同步外部学生切换
  useEffect(() => {
    setEntryStudentName(studentName)
  }, [studentName])

  /** 当切换科目/模式/学生时清除成绩; 当切换考试/成绩数据时加载已有成绩 */
  // 注意: 未选考试时不清除成绩,允许用户直接录入(考试在保存时自动创建)
  const prevEntryDepsRef = useRef('')
  // batch83: 当前录入上下文快照 — AI 解析在途切考试/科目/模式时,
  // 晚到 done 回调据此丢弃旧结果,防旧考试分数写入新考试录入表。
  const entryCtxRef = useRef({ examId: '', subjectId: '', mode: '' })
  entryCtxRef.current = { examId: selectedExamId, subjectId: selectedSubjectId, mode }
  // 服务端基线: 上次回填/加载写入的值。当前值与基线不同 = 教师在途编辑,
  // 后续回填(保存后刷新/页面重拉)不得覆盖 — 否则未保存的改分被静默冲掉。
  const singleBaselineRef = useRef<Record<string, ScoreEntry>>({})
  const allBaselineRef = useRef<Record<string, ScoreEntry>>({})
  useEffect(() => {
    // batch78: depsKey 纳入 selectedExamId — 原不含考试,切考试不触发清空,
    // mergeKeepingDirty 只合并不清除,旧考试分数(含全班他人分数)被保存进新考试。
    const depsKey = `${selectedExamId}|${selectedSubjectId}|${mode}|${entryStudentName}`
    const depsChanged = prevEntryDepsRef.current !== depsKey
    prevEntryDepsRef.current = depsKey

    if (depsChanged) {
      setSingleScores({})
      setAllScores({})
      singleBaselineRef.current = {}
      allBaselineRef.current = {}
    }

    if (!selectedExamId) {
      // 未选考试: 不清除已有输入,允许直接录入
      return
    }

    if (mode === 'single-subject') {
      // 单科模式: 合并而非整体替换 — 保存后 onSaved 只重拉选中学生,
      // currentGrades 可能仅含单人;整体重建会清空其他学生单元格。
      // 切换考试/科目时 depsChanged 已先清空,合并不会残留旧考试数据。
      const incoming = buildSingleScores(currentGrades, selectedExamId, selectedSubjectId)
      setSingleScores((prev) => {
        const merged = mergeKeepingDirty(prev, incoming, singleBaselineRef.current)
        singleBaselineRef.current = { ...singleBaselineRef.current, ...incoming }
        return merged
      })
    } else {
      // 全科模式: 加载当前学生在该考试所有科目的成绩(脏单元格同样保护)
      const incoming = buildAllScores(currentGrades, selectedExamId, entryStudentName)
      setAllScores((prev) => {
        const merged = mergeKeepingDirty(prev, incoming, allBaselineRef.current)
        allBaselineRef.current = { ...allBaselineRef.current, ...incoming }
        return merged
      })
    }
  }, [selectedExamId, selectedSubjectId, mode, entryStudentName, currentGrades])

  /** 加载同班学生在指定考试/科目的成绩 (单科模式) */
  // 代际防护: 快速切换考试/科目时,晚到的旧响应不得覆盖新选择的成绩
  const classGradesGenRef = useRef(0)
  const loadClassGrades = useCallback(
    async (examId: string, subjectId: string) => {
      if (!examId || !subjectId) return
      const gen = ++classGradesGenRef.current
      try {
        const studentNames = students.map((s) => s.name)
        const res = await getAPI().academic.getClassGrades(studentNames, examId, subjectId)
        if (classGradesGenRef.current !== gen) return
        if (res.success && res.data) {
          // 重拉(页面刷新/students 引用变化)不得覆盖教师在途编辑。
          // 基线更新必须在 updater 内与合并同步 — 在外更新会被
          // StrictMode 双调用抢先写入新值,脏判定把未编辑格误判为脏。
          const incoming = buildScoresFromClassGrades(res.data)
          setSingleScores((prev) => {
            const merged = mergeKeepingDirty(prev, incoming, singleBaselineRef.current)
            singleBaselineRef.current = { ...singleBaselineRef.current, ...incoming }
            return merged
          })
        } else {
          // batch255:全班成绩拉不下来要说 —— 上面的 effect 已经把表清空,这里再不出声,
          // 整班看起来像「都还没录」,教师可能重录一遍
          toast.error(
            tr('page.academics.toast.classGradesLoadFailed', { error: getErrorMessage(res) }),
          )
        }
      } catch (err) {
        if (classGradesGenRef.current !== gen) return
        toast.error(tr('page.academics.toast.classGradesLoadFailed', { error: errText(err) }))
      }
    },
    [students],
  )

  // 单科模式切换考试/科目时,加载班级成绩
  useEffect(() => {
    if (mode === 'single-subject' && selectedExamId && selectedSubjectId) {
      loadClassGrades(selectedExamId, selectedSubjectId)
    }
  }, [mode, selectedExamId, selectedSubjectId, loadClassGrades])

  const selectedExam = useMemo(
    () => exams.find((e) => e.id === selectedExamId) ?? null,
    [exams, selectedExamId],
  )

  /** 快速创建考试 / 保存时自动创建 共用的创建实现(成功 toast+选中并返回 id;失败 toast 返回 null) */
  const createExamInternal = useCallback(
    async (opts: {
      name: string
      type: ExamType
      date: string
      successKey: string
      failKey: string
      failWithErrorKey: string
    }): Promise<string | null> => {
      try {
        const res = await getAPI().academic.createExam({
          name: opts.name,
          type: opts.type,
          date: opts.date,
          semester: currentSemester(),
          scope: '',
          subjects: subjects.map((s) => s.id),
        })
        if (res.success && res.data) {
          toast.success(tr(opts.successKey, { name: opts.name }))
          onExamCreated()
          setSelectedExamId(res.data.id)
          return res.data.id
        }
        toast.error(getErrorMessage(res, t(opts.failKey)))
        return null
      } catch (err) {
        toast.error(tr(opts.failWithErrorKey, { error: errText(err) }))
        return null
      }
    },
    [subjects, onExamCreated, t],
  )

  /** 快速创建考试 (无需跳转考试管理 Tab) */
  const handleQuickCreate = useCallback(async () => {
    const name = quickName.trim()
    if (!name) {
      toast.error(t('page.academics.toast.examNameRequired'))
      return
    }
    setQuickCreating(true)
    try {
      const examId = await createExamInternal({
        name,
        type: quickType,
        date: quickDate || todayISO(),
        successKey: 'page.academics.toast.examQuickCreated',
        failKey: 'page.academics.toast.createFailed',
        failWithErrorKey: 'page.academics.toast.createFailedWithError',
      })
      // 仅成功时关闭并重置表单(失败保留输入,与既有行为一致)
      if (examId) {
        setShowQuickCreate(false)
        setQuickName('')
        setQuickDate('')
      }
    } finally {
      setQuickCreating(false)
    }
  }, [quickName, quickType, quickDate, createExamInternal, t])

  /**
   * 解析当前考试: 优先用 selectedExamId; 否则按 examNameInput 查找已有考试;
   * 找不到则自动创建 (名称可选,留空时用"快速录入 YYYY-MM-DD")。
   * 返回 examId 或 null(创建失败时)。
   */
  const resolveExamForSave = useCallback(async (): Promise<string | null> => {
    // 1. 已选择考试
    if (selectedExamId) return selectedExamId

    // 2. 按名称查找已有考试
    const trimmedName = examNameInput.trim()
    if (trimmedName) {
      const existing = exams.find(
        (e) => e.name === trimmedName || e.name.toLowerCase() === trimmedName.toLowerCase(),
      )
      if (existing) {
        setSelectedExamId(existing.id)
        return existing.id
      }
    }

    // 3. 自动创建(名称可选,留空时用"快速录入 YYYY-MM-DD")
    return createExamInternal({
      name:
        trimmedName || `${t('page.academics.entry.quickEntryPrefix', '快速录入')} ${todayISO()}`,
      type: 'other',
      date: todayISO(),
      successKey: 'page.academics.toast.examAutoCreated',
      failKey: 'page.academics.toast.createExamFailed',
      failWithErrorKey: 'page.academics.toast.createExamFailedWithError',
    })
  }, [selectedExamId, examNameInput, exams, createExamInternal, t])

  /** AI 智能解析成绩文本,自动填充分数表 */
  const handleAIParse = useCallback(async () => {
    if (!aiInputText.trim()) {
      toast.error(t('page.academics.toast.pasteRequired'))
      return
    }
    // batch65: 全科模式守卫 — 解析结果按学生名写入 singleScores,
    // 全科表读 allScores(键=科目 id),原先静默无效却假报"匹配 N 名"成功。
    if (mode !== 'single-subject') {
      toast.error(t('page.academics.toast.aiSingleSubjectOnly'))
      return
    }
    if (!currentProvider || !currentModel) {
      toast.error(t('page.academics.toast.aiModelRequired'))
      return
    }
    setAiParsing(true)
    setAiProgress(t('page.academics.ai.parsing', 'AI 解析中...'))
    // batch83: 快照发起时上下文 — done 回调比对,切考试/科目/模式后丢弃旧结果
    const startCtx = { examId: selectedExamId, subjectId: selectedSubjectId, mode }

    const studentNames = getActiveStudentNames(students)
    const systemPrompt = buildAIGradeSystemPrompt(studentNames)

    let fullText = ''
    let streamDone = false

    // F1 修复: sessionId 流路由 — 只处理本次 ai.chat 请求的流事件,
    // 过滤同窗口其他请求(如 Chat 页 Agent 流)推送的无关 delta 串扰
    let mySessionId = ''
    // R112: 记录 unsub 到 ref, 组件卸载时立即取消订阅, 避免监听器泄漏
    const unsub = getAPI().ai.onStream(
      (event: { type: string; delta?: string; message?: string; sessionId?: string }) => {
        if (!mySessionId || event.sessionId !== mySessionId) return
        if (event.type === 'text_delta' && event.delta) {
          fullText += event.delta
          setAiProgress(
            `${t('page.academics.ai.received', '已接收')} ${fullText.length} ${t('page.academics.ai.charsUnit', '字符...')}`,
          )
        } else if (event.type === 'done') {
          streamDone = true
          // batch83: 上下文已变(切考试/科目/模式)→ 丢弃旧解析结果,
          // 防旧考试分数写入新考试录入表(batch78 清表后晚到流仍污染)。
          const cur = entryCtxRef.current
          if (
            cur.examId !== startCtx.examId ||
            cur.subjectId !== startCtx.subjectId ||
            cur.mode !== startCtx.mode
          ) {
            setAiParsing(false)
            return
          }
          const result = parseAIGradesText(fullText, studentNames)
          if (result.ok) {
            const newScores = result.scores
            setSingleScores((prev) => ({ ...prev, ...newScores }))
            setAiProgress(
              `${t('page.academics.ai.parseDonePrefix', '解析完成: 匹配')} ${result.matched} ${t('page.academics.ai.studentsUnit', '名学生')}`,
            )
            toast.success(tr('page.academics.toast.aiFilled', { count: String(result.matched) }))
            // 名单外的行明确报告而不是静默丢弃(更不会模糊错配到别人头上)
            if (result.unmatched.length > 0) {
              toast.warning(
                tr('page.academics.toast.aiUnmatched', { n: String(result.unmatched.length) }) +
                  `: ${result.unmatched.join('、')}`,
                8000,
              )
            }
          } else if (result.reason === 'format') {
            setAiProgress(t('page.academics.ai.parseFormatError', '解析失败: AI 返回格式异常'))
            toast.error(t('page.academics.toast.aiFormatError'))
          } else {
            setAiProgress(t('page.academics.ai.parseJsonError', '解析失败: JSON 解析错误'))
            toast.error(t('page.academics.toast.aiParseFailed'))
          }
          setAiParsing(false)
        } else if (event.type === 'error') {
          streamDone = true
          setAiParsing(false)
          setAiProgress(
            `${t('page.academics.ai.errorPrefix', '错误: ')}${event.message ?? t('error.unknown', '未知错误')}`,
          )
          toast.error(
            t('page.academics.toast.aiErrorWithMessage').replace(
              '{message}',
              event.message ?? t('error.unknown'),
            ),
          )
        }
      },
    )
    // R112: 保存 unsub 到 ref, 组件卸载时立即取消订阅
    aiStreamUnsubRef.current = unsub

    try {
      const res = await getAPI().ai.chat({
        providerId: currentProvider,
        modelId: currentModel,
        messages: [{ role: 'user', content: aiInputText }],
        systemPrompt,
        maxTokens: 2000,
      })
      // F1: 记录本次请求的 sessionId,供上方 onStream 回调过滤
      // (主进程先回 invoke 再推送流事件,IPC 消息按序到达,此处赋值先于首个流事件)
      mySessionId = res.sessionId ?? ''
    } catch (err) {
      setAiParsing(false)
      setAiProgress(`${t('page.academics.ai.callFailedPrefix', '调用失败: ')}${errText(err)}`)
      toast.error(tr('page.academics.toast.aiCallFailed', { error: errText(err) }))
    } finally {
      // 延迟取消订阅,确保所有流事件都已接收
      // R95 修复: 用 ref 跟踪定时器,组件卸载时清理,避免在已卸载组件上调用 setState
      // R112: 同时清理 unsub ref, 避免重复调用
      const timer = setTimeout(() => {
        // 防呆: 只清自己的引用 — error 后立即重试时,旧定时器不得
        // 抹掉新一次解析的 timer/unsub 跟踪(否则卸载泄漏新订阅)
        if (aiStreamTimerRef.current === timer) aiStreamTimerRef.current = null
        if (!streamDone) {
          setAiParsing(false)
          setAiProgress(t('page.academics.ai.timeout', '超时: AI 响应超时'))
        }
        unsub()
        if (aiStreamUnsubRef.current === unsub) aiStreamUnsubRef.current = null
      }, 30000)
      aiStreamTimerRef.current = timer
    }
  }, [
    aiInputText,
    currentProvider,
    currentModel,
    students,
    t,
    mode,
    selectedExamId,
    selectedSubjectId,
  ])

  /** 分数表更新通用实现(单科按学生名 / 全科按科目 id — 仅 setter 与 key 不同) */
  const updateScoreIn = useCallback(
    (
      setter: Dispatch<SetStateAction<Record<string, ScoreEntry>>>,
      key: string,
      field: 'score' | 'rank',
      value: string,
    ) => {
      setter((prev) => ({
        ...prev,
        [key]: {
          score: prev[key]?.score ?? '',
          rank: prev[key]?.rank ?? '',
          [field]: value,
        },
      }))
    },
    [],
  )

  /** 单科模式: 更新学生分数 */
  const updateSingleScore = useCallback(
    (name: string, field: 'score' | 'rank', value: string) =>
      updateScoreIn(setSingleScores, name, field, value),
    [updateScoreIn],
  )

  /** 全科模式: 更新科目分数 */
  const updateAllScore = useCallback(
    (subjectId: string, field: 'score' | 'rank', value: string) =>
      updateScoreIn(setAllScores, subjectId, field, value),
    [updateScoreIn],
  )

  /**
   * 保存流程公共实现: 解析/创建考试 → batchSetGrades → toast。
   * 单科/全科两条 handler 仅 records 构建与成功文案不同。
   */
  const saveRecords = useCallback(
    async (
      buildRecords: () => Array<Omit<GradeRecord, 'updatedAt'>>,
      successKey: 'page.academics.toast.savedNGrades' | 'page.academics.toast.savedNSubjects',
    ) => {
      setSaving(true)
      try {
        // 记录构建(严格解析)可能抛校验错误 — 必须在 try 内,
        // 以错误提示告知教师,而不是未处理拒绝
        const records = buildRecords()
        if (records.length === 0) {
          toast.error(t('page.academics.toast.noGradesToSave'))
          return
        }
        const examId = await resolveExamForSave()
        if (!examId) return
        const finalRecords = records.map((r) => ({ ...r, examId }))
        const res = await getAPI().academic.batchSetGrades(finalRecords)
        if (res.success) {
          toast.success(tr(successKey, { count: finalRecords.length }))
          onSaved()
        } else {
          toast.error(getErrorMessage(res, t('toast.common.saveFailed')))
        }
      } catch (err) {
        toast.error(tr('page.academics.toast.saveFailedWithError', { error: errText(err) }))
      } finally {
        setSaving(false)
      }
    },
    [resolveExamForSave, onSaved, t],
  )

  /** 保存单科成绩 (批量) — 考试未选时自动解析/创建 */
  const handleSaveSingle = useCallback(async () => {
    if (!selectedSubjectId) {
      toast.error(t('page.academics.toast.selectSubject'))
      return
    }
    const subject = subjectMap[selectedSubjectId]
    if (!subject) return

    await saveRecords(
      () => buildSingleSaveRecords(singleScores, selectedSubjectId, subject),
      'page.academics.toast.savedNGrades',
    )
  }, [selectedSubjectId, subjectMap, singleScores, saveRecords, t])

  /** 保存全科成绩 — 考试未选时自动解析/创建 */
  const handleSaveAll = useCallback(async () => {
    if (!entryStudentName) {
      toast.error(t('page.academics.toast.selectStudent'))
      return
    }

    await saveRecords(
      () => buildAllSaveRecords(allScores, entryStudentName, subjectMap),
      'page.academics.toast.savedNSubjects',
    )
  }, [entryStudentName, subjectMap, allScores, saveRecords, t])

  return {
    // 模式与选择器
    mode,
    setMode,
    selectedExamId,
    setSelectedExamId,
    examNameInput,
    setExamNameInput,
    selectedSubjectId,
    setSelectedSubjectId,
    entryStudentName,
    setEntryStudentName,
    sortedExams,
    selectedExam,
    // 分数表
    singleScores,
    updateSingleScore,
    allScores,
    updateAllScore,
    // 保存
    saving,
    handleSaveSingle,
    handleSaveAll,
    // 快速建考试
    showQuickCreate,
    setShowQuickCreate,
    quickName,
    setQuickName,
    quickType,
    setQuickType,
    quickDate,
    setQuickDate,
    quickCreating,
    handleQuickCreate,
    // AI 智能录入
    showAIEntry,
    setShowAIEntry,
    aiInputText,
    setAiInputText,
    aiParsing,
    aiProgress,
    currentProvider,
    currentModel,
    handleAIParse,
  }
}
