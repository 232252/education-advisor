// =============================================================
// useClassForm — 建班/改班成功后必须使共享班级 store 的 TTL 失效
//
// 复现 CDP 实测缺陷: 新建班级后立刻去「学生」页添加学生,表单班级下拉
// 仍是旧缓存(空),提示"请先创建班级"。根因: 共享 class store 有 3s TTL,
// 建班只 force 刷新了班级页自己的读取,未重置 lastFetchedAt,学生页
// 非强制 fetch 命中旧缓存。写后必须 invalidate,让下一处读取强制重拉。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ class: { create: mocks.create, update: mocks.update } }),
  errText: (e: unknown) => String(e),
}))

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useClassForm } from '../../../../src/renderer/pages/Classes/hooks/useClassForm'
import { useClassStore } from '../../../../src/renderer/stores/class/store'

beforeEach(() => {
  vi.clearAllMocks()
  // 模拟「刚拉取过、缓存新鲜」的状态(TTL 内)
  useClassStore.setState({ items: [], lastFetchedAt: Date.now(), settled: true } as never)
})

describe('useClassForm 写后使班级缓存失效', () => {
  it('新建班级成功后 lastFetchedAt 归零(学生页可立即读到新班级)', async () => {
    mocks.create.mockResolvedValue({ success: true, data: { id: 'c1', class_id: 'G7-1' } })
    const reload = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useClassForm([], reload))
    act(() => result.current.openCreate())
    act(() => result.current.onNameChange('七年级1班'))
    act(() => result.current.onClassIdChange('G7-1'))
    await act(async () => {
      await result.current.handleSave()
    })
    expect(mocks.create).toHaveBeenCalled()
    expect(useClassStore.getState().lastFetchedAt).toBe(0)
  })

  it('编辑班级成功后 lastFetchedAt 归零', async () => {
    mocks.update.mockResolvedValue({ success: true })
    const reload = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useClassForm([{ id: 'c1', class_id: 'G7-1', name: '旧名', archived: false } as never], reload),
    )
    act(() => result.current.openEdit({ id: 'c1', class_id: 'G7-1', name: '旧名', archived: false } as never))
    act(() => result.current.onNameChange('新名'))
    await act(async () => {
      await result.current.handleSave()
    })
    expect(mocks.update).toHaveBeenCalled()
    expect(useClassStore.getState().lastFetchedAt).toBe(0)
  })

  it('新建失败时不失效缓存(保留旧数据)', async () => {
    mocks.create.mockResolvedValue({ success: false, error: '编号已存在' })
    const reload = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useClassForm([], reload))
    const before = useClassStore.getState().lastFetchedAt
    act(() => result.current.openCreate())
    act(() => result.current.onNameChange('七年级1班'))
    act(() => result.current.onClassIdChange('G7-1'))
    await act(async () => {
      await result.current.handleSave()
    })
    expect(useClassStore.getState().lastFetchedAt).toBe(before)
  })
})