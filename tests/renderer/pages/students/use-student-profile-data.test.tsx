// =============================================================
// batch 253 — useStudentProfileData 要把「档案这一份没加载成功」告诉页面
//
// 缺陷形态:hook 用 useMultiLoader 加载 5 份数据,fetcher 在 !success 时 throw、errors 里记着,
// 可返回值把 errors 丢了 —— 页面无从知道档案没加载成功,拿 {} 当档案去渲染编辑表单。
// =============================================================

import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  score: vi.fn(),
  history: vi.fn(),
  codes: vi.fn(),
  agentList: vi.fn(),
  profileGet: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    eaa: { score: mocks.score, history: mocks.history, codes: mocks.codes },
    agent: { list: mocks.agentList },
    profile: { get: mocks.profileGet },
  }),
}))

import { useStudentProfileData } from '../../../../src/renderer/pages/Students/hooks/useStudentProfileData'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.score.mockResolvedValue({ success: true, data: { total: 90 } })
  mocks.history.mockResolvedValue({ success: true, data: { events: [] } })
  mocks.codes.mockResolvedValue({ success: true, data: { codes: [] } })
  mocks.agentList.mockResolvedValue([])
  mocks.profileGet.mockResolvedValue({ success: true, data: { phone: '13800000000' } })
})

describe('useStudentProfileData — 档案的加载状态', () => {
  it('全部成功:profileState 为 ready,errors 为空', async () => {
    const { result } = renderHook(() => useStudentProfileData('张三'))
    await waitFor(() => expect(result.current.profileState).toBe('ready'))
    expect(result.current.profileData).toEqual({ phone: '13800000000' })
    expect(result.current.errors).toEqual({})
  })

  it('profile.get 回失败信封:profileState 为 error,errors.profileData 带着原因,profileData 是空对象', async () => {
    mocks.profileGet.mockResolvedValue({ success: false, error: '档案文件已损坏' })
    const { result } = renderHook(() => useStudentProfileData('张三'))
    await waitFor(() => expect(result.current.profileState).toBe('error'))
    expect(result.current.profileData).toEqual({})
    expect(result.current.errors.profileData).toBeInstanceOf(Error)
    // 其余几份不受影响
    expect(result.current.score).toEqual({ total: 90 })
  })

  it('还没落定之前是 loading', async () => {
    mocks.profileGet.mockImplementation(() => new Promise(() => {}))
    const { result } = renderHook(() => useStudentProfileData('张三'))
    expect(result.current.profileState).toBe('loading')
    expect(result.current.profileData).toEqual({})
  })

  it('换学生后重新加载:状态跟着新结果走', async () => {
    mocks.profileGet.mockResolvedValueOnce({ success: false, error: 'x' })
    const { result, rerender } = renderHook(
      ({ name }: { name: string }) => useStudentProfileData(name),
      { initialProps: { name: '张三' } },
    )
    await waitFor(() => expect(result.current.profileState).toBe('error'))
    rerender({ name: '李四' })
    await waitFor(() => expect(result.current.profileState).toBe('ready'))
    expect(result.current.errors).toEqual({})
  })
})
