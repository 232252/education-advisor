// =============================================================
// useGradeEntry — 保存校验接线测试
// 记录构建(严格解析)抛出的校验错误必须被保存处理器捕获并提示教师,
// 不得成为未处理拒绝(页面崩溃),也不得触发任何写入。
// =============================================================

import type { EAAStudent, SubjectDef } from '@shared/types'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toastMocks } from '../../helpers/mock-toast'

const mocks = vi.hoisted(() => ({
  batchSetGrades: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    academic: { batchSetGrades: mocks.batchSetGrades, getClassGrades: vi.fn() },
    ai: { onStream: vi.fn(() => () => {}), chat: vi.fn() },
  }),
}))

vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { useGradeEntry } from '../../../../src/renderer/pages/Academics/hooks/useGradeEntry'

const student = (name: string): EAAStudent =>
  ({ name, class_id: 'c1', status: 'Active' }) as EAAStudent

const subjectMap: Record<string, SubjectDef> = {
  chinese: { id: 'chinese', name: '语文', category: 'core', fullMark: 150 },
}

function setup() {
  return renderHook(() =>
    useGradeEntry({
      studentName: '张三',
      students: [student('张三')],
      subjects: Object.values(subjectMap),
      subjectMap,
      exams: [],
      currentGrades: [],
      onSaved: vi.fn(),
      onExamCreated: vi.fn(),
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.batchSetGrades.mockResolvedValue({ success: true })
})

describe('保存校验接线', () => {
  it('单科: 非法分数 → 错误提示含学生名,不触发写入', async () => {
    const { result } = setup()
    act(() => result.current.setSelectedSubjectId('chinese'))
    // 等回填 effect 完成后再录入,避免被清空
    await act(async () => {})
    act(() => result.current.updateSingleScore('张三', 'score', 'abc'))
    await act(async () => {
      await result.current.handleSaveSingle()
    })
    expect(toastMocks.error).toHaveBeenCalled()
    expect(String(toastMocks.error.mock.calls[0][0])).toContain('张三')
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
    expect(result.current.saving).toBe(false)
  })

  it('全科: 非法分数 → 错误提示含科目,不触发写入', async () => {
    const { result } = setup()
    act(() => result.current.setMode('all-subjects'))
    await act(async () => {})
    act(() => result.current.updateAllScore('chinese', 'score', 'abc'))
    await act(async () => {
      await result.current.handleSaveAll()
    })
    expect(toastMocks.error).toHaveBeenCalled()
    expect(String(toastMocks.error.mock.calls[0][0])).toContain('chinese')
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
    expect(result.current.saving).toBe(false)
  })
})