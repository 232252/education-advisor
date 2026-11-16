// =============================================================
// batch 65 — AI 智能录入在全科模式静默无效
// handleAIParse 无条件 setSingleScores(键=学生名),全科表读 allScores
// (键=科目 id);AI 按钮两种模式均可见。全科模式粘贴解析 → toast 报
// "匹配 N 名学生"成功,表格却无任何填充(假成功)。
// 契约: 全科模式明确提示不支持(不发起请求/不假报成功)。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { toastMocks } from '../../helpers/mock-toast'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EAAStudent } from '@shared/types'

const mocks = vi.hoisted(() => ({
  onStream: vi.fn(),
  chat: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    ai: { onStream: mocks.onStream, chat: mocks.chat },
    academic: { createExam: vi.fn() },
  }),
}))

vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

import { useChatStore } from '../../../../src/renderer/stores/chat/store'
import { useGradeEntry } from '../../../../src/renderer/pages/Academics/hooks/useGradeEntry'

const student = (name: string): EAAStudent =>
  ({ name, class_id: 'c1', status: 'Active' }) as EAAStudent

const STUDENTS = [student('张三'), student('李四')]

function setup() {
  return renderHook(() =>
    useGradeEntry({
      studentName: '张三',
      students: STUDENTS,
      subjects: [],
      subjectMap: {},
      exams: [],
      currentGrades: [],
      onSaved: vi.fn(),
      onExamCreated: vi.fn(),
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({ currentProvider: 'prov', currentModel: 'model1' })
})

describe('AI 智能录入 — 全科模式守卫', () => {
  it('全科模式: 明确提示且不发起请求(不假报成功)', async () => {
    const { result } = setup()
    act(() => {
      result.current.setMode('all-subjects')
      result.current.setAiInputText('张三 88 李四 92')
    })
    await act(async () => {
      await result.current.handleAIParse()
    })
    // 缺陷形态: 发起请求 → done 后 setSingleScores(全科表不读) + 成功 toast
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
    // 应有明确提示(错误/警告均可),不得静默
    expect(toastMocks.error.mock.calls.length + toastMocks.warning.mock.calls.length).toBeGreaterThan(0)
    expect(result.current.aiParsing).toBe(false)
  })

  it('单科模式照常发起(不回归)', async () => {
    const { result } = setup()
    act(() => {
      result.current.setAiInputText('张三 88')
    })
    mocks.onStream.mockImplementation(() => () => {})
    mocks.chat.mockResolvedValue({ sessionId: 's1' })
    await act(async () => {
      await result.current.handleAIParse()
    })
    expect(mocks.chat).toHaveBeenCalledTimes(1)
  })
})