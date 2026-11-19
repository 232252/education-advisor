// =============================================================
// Academic 考试 handler — 考试列表/新建/删除
// =============================================================

import { isRealIsoDate } from '@shared/academic-time'
import * as IPC from '@shared/ipc-channels'
import type { ExamDef } from '@shared/types'
import type { IpcMainInvokeEvent } from 'electron'
import { academicService } from '../../services/academic-service'
import { handleIpc } from '../handle'
import { academicCache, invalidateOnExamsWrite } from './cache'

export function registerAcademicExamHandlers(): void {
  // 列出考试(可选 ?semester=xxx)
  handleIpc(IPC.IPC_ACADEMIC_LIST_EXAMS, async (_e: IpcMainInvokeEvent, semester?: string) => {
    // R136 优化: TTL 缓存 key 按 semester 区分。
    // batch97: 空参哨兵改 '\0all\0'(与 getClassGrades 同口径) — 原 'all'
    // 与真实学期名 'all' 同键互串,先查者结果污染后查者直至 TTL/失效。
    const cacheKey = semester ?? '\0all\0'
    const cached = academicCache.exams.get(cacheKey)
    if (cached) {
      return { success: true, data: cached }
    }
    const data = await academicService.listExams(semester)
    academicCache.exams.set(cacheKey, data)
    return { success: true, data }
  })

  // 新建考试
  handleIpc(
    IPC.IPC_ACADEMIC_CREATE_EXAM,
    async (_e: IpcMainInvokeEvent, exam: Omit<ExamDef, 'id' | 'createdAt'>) => {
      if (!exam || typeof exam !== 'object') {
        throw new Error('exam must be a non-null object')
      }
      if (!exam.name || typeof exam.name !== 'string') {
        throw new Error('exam.name is required')
      }
      // batch130: 空白名拒绝+归一 — '   ' 原样落盘学业页无名考试
      // (date/subjects 已有 trim 校验 batch121,name 漏网)。
      if (exam.name.trim().length === 0) {
        throw new Error('exam.name must not be blank')
      }
      exam.name = exam.name.trim()
      // batch133: semester 同口径校验 — 原直接透传,semester:42/缺省落盘后
      // listExams(semester) 严格 === 永远筛不到该考试,静默消失。
      if (typeof exam.semester !== 'string' || exam.semester.trim().length === 0) {
        throw new Error('exam.semester must be a non-empty string')
      }
      exam.semester = exam.semester.trim()
      // date 必须是非空字符串: number 等非法值落盘后,渲染端
      // sortByDateDesc 对 number 调 .localeCompare 抛 TypeError
      if (typeof exam.date !== 'string' || exam.date.trim().length === 0) {
        throw new Error('exam.date must be a non-empty string (YYYY-MM-DD)')
      }
      // batch84: 须为真实存在的历法日期 — '2026-13-99'/'昨天'/'2026-5-1'
      // 落盘后学业页排序/学期筛选静默错乱,入口拒绝。
      if (!isRealIsoDate(exam.date.trim())) {
        throw new Error('exam.date must be a real calendar date (YYYY-MM-DD)')
      }
      // batch121: 校验按 trim 却按原值落盘 — ' 2026-05-01' 字典序恒排最前,
      // 区间键/eaa.range 收带空格日期被拒 → 操行对比静默消失。归一后落盘。
      exam.date = exam.date.trim()
      if (!Array.isArray(exam.subjects)) {
        throw new Error('exam.subjects must be an array')
      }
      // Bug R111-2 修复: subjects 必须是 string[] (subject IDs)。
      // 旧实现只检查 Array.isArray, 接受对象数组后被存入 exams.json,
      // 导致 setGrade 的 exam.subjects.includes(subjectId) 永远 false。
      // 此处强制规范化为 string[], 拒绝非法元素。
      const normalizedSubjects: string[] = []
      for (const s of exam.subjects) {
        // batch121: 空串/纯空白科目拒绝 — 与 batch100 服务层「subjectId
        // 必须非空」同口径,空科目考试建成后该科永远无法录分。
        if (typeof s === 'string') {
          if (s.trim().length === 0) {
            throw new Error('exam.subjects must not contain empty subject IDs')
          }
          normalizedSubjects.push(s.trim())
        } else if (s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string') {
          // 容错: 接受 {id, name, fullMark} 形式, 提取 id
          const id = (s as { id: string }).id.trim()
          if (id.length === 0) {
            throw new Error('exam.subjects must not contain empty subject IDs')
          }
          normalizedSubjects.push(id)
        } else {
          throw new Error('exam.subjects must be an array of subject ID strings')
        }
      }
      exam.subjects = normalizedSubjects
      const data = await academicService.createExam(exam)
      // R136: 新建考试会影响 listExams 结果, 失效所有 exams 缓存
      invalidateOnExamsWrite()
      return { success: true, data }
    },
  )

  // 删除考试
  handleIpc(IPC.IPC_ACADEMIC_DELETE_EXAM, async (_e: IpcMainInvokeEvent, examId: string) => {
    if (typeof examId !== 'string' || examId.trim().length === 0) {
      throw new Error('examId must be a non-empty string')
    }
    await academicService.deleteExam(examId)
    // R136: deleteExam 会级联删除成绩, 失效 exams + grades + classGrades
    invalidateOnExamsWrite()
    return { success: true }
  })
}
