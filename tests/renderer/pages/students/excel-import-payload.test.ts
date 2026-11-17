// =============================================================
// batch 91 — Excel 导入确认载荷必须携带考号
// 缺陷: handleConfirmExcelImport 构造 rows 时逐字段拷贝漏掉 examNumber,
// 预览里能看考号,确认后 IPC 载荷为空 → 档案考号永不落盘(UI 链路断点)。
// 契约: 预览行的 examNumber 原样进入 importExcel 载荷。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import type { StudentImportPreview } from '@shared/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const parseExcelMock = vi.fn()
const importExcelMock = vi.fn()
const onImportProgressMock = vi.fn(() => vi.fn())

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { useStudentActions } from '../../../../src/renderer/pages/Students/hooks/useStudentActions'

const preview: StudentImportPreview = {
  success: true,
  rows: [
    {
      row: 2,
      name: '张三',
      studentId: 'S-001',
      examNumber: 'EX-2026-001',
      className: '七年级1班',
      classId: 'G7-1',
      alreadyExists: false,
    },
  ],
  errors: [],
  totalRows: 1,
}

function renderActions() {
  return renderHook(() =>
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
      setActionMessageAuto: vi.fn(),
      setAddingStudent: vi.fn(),
      newStudentName: '',
      newStudentClassId: '',
      setNewStudentName: vi.fn(),
      setNewStudentClassId: vi.fn(),
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  parseExcelMock.mockResolvedValue(preview)
  importExcelMock.mockResolvedValue({ success: true, total: 1, imported: 1, failed: [] })
  setWindowApi({
    students: {
      parseExcel: parseExcelMock,
      importExcel: importExcelMock,
      onImportProgress: onImportProgressMock,
    },
    sys: {
      openDialog: vi.fn(async () => ({ canceled: false, filePaths: ['C:/in/students.xlsx'] })),
    },
  })
})
afterEach(() => {
  clearWindowApi()
})

describe('handleConfirmExcelImport — 考号载荷', () => {
  it('预览行 examNumber 原样进入 importExcel 载荷', async () => {
    const { result } = renderActions()
    await act(async () => {
      await result.current.handleImportExcel()
    })
    expect(result.current.excelImport.preview?.rows[0].examNumber).toBe('EX-2026-001')
    await act(async () => {
      await result.current.handleConfirmExcelImport()
    })
    expect(importExcelMock).toHaveBeenCalledTimes(1)
    const params = importExcelMock.mock.calls[0][0] as {
      rows: Array<{ examNumber?: string; studentId?: string }>
    }
    expect(params.rows[0].examNumber).toBe('EX-2026-001')
    expect(params.rows[0].studentId).toBe('S-001')
  })
})