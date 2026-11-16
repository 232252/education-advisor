// =============================================================
// batch 83 — AI 录入流须代际守卫(切考试后旧分不得写新考试)
// handleAIParse done 回调直接 setSingleScores 不校验当前 examId/subjectId。
// AI 解析在途时教师切考试(batch78 已清表),晚到解析结果仍落新考试录入表,
// 保存即污染新考试成绩。契约: done 比对发起时快照,上下文已变则丢弃。
// =============================================================

import type { EAAStudent, GradeRecord, SubjectDef } from '@shared/types'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  onStream: vi.fn(),
  chat: vi.fn(),
  getClassGrades: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    ai: { onStream: mocks.onStream, chat: mocks.chat },
    academic: { getClassGrades: mocks.getClassGrades, createExam: vi.fn() },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { useGradeEntry } from '../../../../src/renderer/pages/Academics/hooks/useGradeEntry'
import { useChatStore } from '../../../../src/renderer/stores/chat/store'

const student = (name: string): EAAStudent =>
  ({ name, class_id: 'c1', status: 'Active' }) as EAAStudent
const STUDENTS = [student('张三'), student('李四')]
const subjectMap: Record<string, SubjectDef> = {
  chinese: { id: 'chinese', name: '语文', category: 'core', fullMark: 150 },
}
const EXAMS = [
  { id: 'e1', name: '期中', type: 'midterm', date: '2026-04-20', semester: '2026春', subjects: ['chinese'], createdAt: '' },
  { id: 'e2', name: '期末', type: 'final', date: '2026-06-20', semester: '2026春', subjects: ['chinese'], createdAt: '' },
]

function setup() {
  return renderHook(
    ({ grades }: { grades: GradeRecord[] }) =>
      useGradeEntry({
        studentName: '张三',
        students: STUDENTS,
        subjects: Object.values(subjectMap),
        subjectMap,
        exams: EXAMS,
        currentGrades: grades,
        onSaved: vi.fn(),
        onExamCreated: vi.fn(),
      }),
    { initialProps: { grades: [] as GradeRecord[] } },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({ currentProvider: 'prov', currentModel: 'model1' })
  mocks.getClassGrades.mockResolvedValue({ success: true, data: {} })
})

describe('AI 录入流 — 切考试代际守卫', () => {
  it('解析在途切考试: 晚到 done 结果不写入新考试录入表', async () => {
    let captured: ((e: { type: string; delta?: string; sessionId?: string }) => void) | null = null
    mocks.onStream.mockImplementation((cb: typeof captured) => {
      captured = cb
      return () => {}
    })
    mocks.chat.mockResolvedValue({ sessionId: 's1' })
    const { result } = setup()
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
      result.current.setAiInputText('张三 90')
    })
    await act(async () => {
      await result.current.handleAIParse()
    })
    expect(captured).not.toBeNull()

    // 解析在途切到 e2(清表)
    act(() => result.current.setSelectedExamId('e2'))
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    // e1 的晚到解析结果到达
    await act(async () => {
      captured?.({ type: 'text_delta', delta: '[{"name":"张三","score":90}]', sessionId: 's1' })
      captured?.({ type: 'done', sessionId: 's1' })
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    // 不得写入新考试 e2 的录入表
    expect(result.current.singleScores['张三']).toBeUndefined()
  })

  it('未切考试: 解析结果正常填充(回归锚)', async () => {
    let captured: ((e: { type: string; delta?: string; sessionId?: string }) => void) | null = null
    mocks.onStream.mockImplementation((cb: typeof captured) => {
      captured = cb
      return () => {}
    })
    mocks.chat.mockResolvedValue({ sessionId: 's1' })
    const { result } = setup()
    act(() => {
      result.current.setSelectedExamId('e1')
      result.current.setSelectedSubjectId('chinese')
      result.current.setAiInputText('张三 90')
    })
    await act(async () => {
      await result.current.handleAIParse()
    })
    await act(async () => {
      captured?.({ type: 'text_delta', delta: '[{"name":"张三","score":90}]', sessionId: 's1' })
      captured?.({ type: 'done', sessionId: 's1' })
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    await waitFor(() => expect(result.current.singleScores['张三']?.score).toBe('90'))
  })
})