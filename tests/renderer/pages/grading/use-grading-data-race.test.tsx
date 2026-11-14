// =============================================================
// useGradingData — reloadDetail 迟到响应竞态
//
// 缺陷: selectTask 快切 A→B 时,reloadDetail(A) 的响应晚到仍
// setDetail(A详情) 并回写 detailIdRef=A → 页面显示错任务,
// 后续复核/删除操作打错对象。契约: 响应落地前校验 detailIdRef。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getTask: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: { listTasks: mocks.listTasks, getTask: mocks.getTask } }),
}))

import { useGradingData } from '../../../../src/renderer/pages/Grading/hooks/useGradingData'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const taskA = { id: 'A', name: '任务A' }
const taskB = { id: 'B', name: '任务B' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listTasks.mockResolvedValue({ success: true, data: [] })
})

describe('useGradingData — 详情迟到响应', () => {
  it('快切 A→B:A 的迟到详情不得覆盖 B', async () => {
    const staleA = deferred<{ success: boolean; data: typeof taskA }>()
    mocks.getTask
      .mockReturnValueOnce(staleA.promise) // selectTask('A') 挂起
      .mockResolvedValueOnce({ success: true, data: taskB }) // selectTask('B') 立即

    const { result } = renderHook(() => useGradingData())
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => result.current.selectTask('A'))
    act(() => result.current.selectTask('B'))
    await waitFor(() => expect(result.current.detail?.id).toBe('B'))

    await act(async () => {
      staleA.resolve({ success: true, data: taskA })
      await staleA.promise
    })

    // 修复点: A 的迟到响应必须被丢弃
    expect(result.current.detail?.id).toBe('B')
  })

  it('未切换时详情正常加载', async () => {
    mocks.getTask.mockResolvedValueOnce({ success: true, data: taskA })
    const { result } = renderHook(() => useGradingData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => result.current.selectTask('A'))
    await waitFor(() => expect(result.current.detail?.id).toBe('A'))
  })
})