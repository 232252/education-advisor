// =============================================================
// batch 34 — 添加学生后分班失败不得假报成功
// class.assign 返回 {success:false}(目标班被删/名字非法)不抛错,
// 原返回值被忽略、catch 不命中 → 学生未分班却提示"成功"。
// 契约: 分班失败信封 → 提示失败,不报成功。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const addStudentMock = vi.fn()
const assignMock = vi.fn()

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  addStudentMock.mockResolvedValue({ success: true })
  assignMock.mockResolvedValue({ success: false, error: '班级不存在' })
  setWindowApi({
    eaa: { addStudent: addStudentMock },
    class: { assign: assignMock },
  })
})
afterEach(() => {
  clearWindowApi()
})

import { useStudentActions } from '../../../../src/renderer/pages/Students/hooks/useStudentActions'

function renderActions() {
  const setActionMessageAuto = vi.fn()
  const utils = renderHook(() =>
    useStudentActions({
      students: [],
      classList: [],
      selectedStudent: null,
      setSelectedStudent: vi.fn(),
      selectedNames: new Set(),
      batchAssignTarget: '',
      setBatchAssigning: vi.fn(),
      setBatchDeleting: vi.fn(),
      exitSelectMode: vi.fn(),
      loadStudents: vi.fn(async () => {}),
      setActionMessageAuto,
      setAddingStudent: vi.fn(),
      newStudentName: '新生',
      newStudentClassId: 'c1',
      setNewStudentName: vi.fn(),
      setNewStudentClassId: vi.fn(),
    }),
  )
  return { ...utils, setActionMessageAuto }
}

describe('useStudentActions — 分班失败信封', () => {
  it('class.assign {success:false} → 提示失败,不报成功', async () => {
    const { result, setActionMessageAuto } = renderActions()
    await act(async () => {
      await result.current.handleAddStudent()
    })
    expect(assignMock).toHaveBeenCalled()
    const msgs = setActionMessageAuto.mock.calls.map((c) => c[0] as string)
    // 不得出现成功提示
    expect(msgs.some((m) => m.includes('成功'))).toBe(false)
    // 应出现失败提示
    expect(msgs.some((m) => m.includes('失败'))).toBe(true)
  })
})