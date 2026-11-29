// =============================================================
// batch 262 — Excel 导入:进度订阅出事不能把对话框锁死
// 缺陷: handleConfirmExcelImport 先置 importing:true,再在 try 之外订阅进度推送;
//       订阅一抛错,importing 永远是 true —— 对话框关不掉(导入中禁止关闭)、
//       提示不出、只留一个未处理的拒绝。
// 契约: 订阅出事与导入失败同一待遇 —— 报「导入失败」、importing 复位、不发导入请求、框能关;
//       订阅成功时进度推送照常进状态,导入结束(成败都算)退订恰好一次。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import type { StudentImportPreview } from '@shared/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toastMocks } from '../../helpers/mock-toast'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

import { useStudentActions } from '../../../../src/renderer/pages/Students/hooks/useStudentActions'

const parseExcelMock = vi.fn()
const importExcelMock = vi.fn()
type ProgressListener = (data: { current: number; total: number }) => void
let progressListener: ProgressListener | undefined
const unsubscribeMock = vi.fn()
const onImportProgressMock = vi.fn((_listener: ProgressListener) => {
  progressListener = _listener
  return unsubscribeMock
})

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

async function openPreview() {
  const { result } = renderActions()
  await act(async () => {
    await result.current.handleImportExcel()
  })
  expect(result.current.excelImport.preview).not.toBeNull()
  return { result }
}

beforeEach(() => {
  vi.clearAllMocks()
  progressListener = undefined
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

describe('handleConfirmExcelImport — 进度订阅', () => {
  it('订阅时抛错:报「导入失败」、importing 复位、不发导入请求、框能关', async () => {
    onImportProgressMock.mockImplementationOnce(() => {
      throw new Error('window.api.students.onImportProgress is not a function')
    })
    const { result } = await openPreview()

    await act(async () => {
      await result.current.handleConfirmExcelImport()
    })

    expect(toastMocks.error).toHaveBeenCalledTimes(1)
    expect(result.current.excelImport.importing).toBe(false)
    expect(result.current.excelImport.open).toBe(true)
    expect(importExcelMock).not.toHaveBeenCalled()

    // importing 已复位 → 关闭生效
    act(() => {
      result.current.handleCloseExcelImport()
    })
    expect(result.current.excelImport.open).toBe(false)
  })

  it('订阅成功:进度推送进状态,导入结束后退订恰好一次', async () => {
    let resolveImport: (value: { success: boolean; total: number; imported: number; failed: never[] }) => void = () => {}
    importExcelMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveImport = resolve
        }),
    )
    const { result } = await openPreview()

    let pending: Promise<void> | undefined
    act(() => {
      pending = result.current.handleConfirmExcelImport()
    })
    expect(result.current.excelImport.importing).toBe(true)
    expect(onImportProgressMock).toHaveBeenCalledTimes(1)
    expect(unsubscribeMock).not.toHaveBeenCalled()

    act(() => {
      progressListener?.({ current: 3, total: 10 })
    })
    expect(result.current.excelImport.progress).toEqual({ current: 3, total: 10 })

    await act(async () => {
      resolveImport({ success: true, total: 1, imported: 1, failed: [] })
      await pending
    })
    expect(result.current.excelImport.importing).toBe(false)
    expect(unsubscribeMock).toHaveBeenCalledTimes(1)
  })

  it('导入请求抛错:同样报错、复位、退订', async () => {
    importExcelMock.mockImplementationOnce(() => {
      throw new Error('ipc closed')
    })
    const { result } = await openPreview()

    await act(async () => {
      await result.current.handleConfirmExcelImport()
    })

    expect(toastMocks.error).toHaveBeenCalledTimes(1)
    expect(result.current.excelImport.importing).toBe(false)
    expect(unsubscribeMock).toHaveBeenCalledTimes(1)
  })
})
