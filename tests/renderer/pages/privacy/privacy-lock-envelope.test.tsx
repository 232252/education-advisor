// =============================================================
// batch 109 — usePrivacyData.handleLock 信封假成功(安全)
// privacy.lock 经 handleIpc 把异常转 {success:false} 信封不抛错;
// 原实现只 catch 抛错 → 锁定失败仍 toast「已锁定」并清空 UI,
// 主进程内存密码实际未清,教师误以为隐私库已上锁。
// 契约: success:false → 错误提示且保留 unlocked/映射状态。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { toastMocks } from '../../helpers/mock-toast'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  init: vi.fn(),
  load: vi.fn(),
  lock: vi.fn(),
  dryrun: vi.fn(),
  backup: vi.fn(),
  add: vi.fn(),
  list: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    privacy: {
      status: mocks.status,
      init: mocks.init,
      load: mocks.load,
      lock: mocks.lock,
      dryrun: mocks.dryrun,
      backup: mocks.backup,
      add: mocks.add,
      list: mocks.list,
    },
  }),
  getErrorMessage: (r: { error?: string }) => r?.error ?? '未知错误',
}))

vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

import { usePrivacyData } from '../../../../src/renderer/pages/Privacy/hooks/usePrivacyData'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.status.mockResolvedValue({ unlocked: true })
})

describe('handleLock — 信封失败不得假报已锁定', () => {
  it('success:false → 错误提示且保留解锁态与映射', async () => {
    mocks.load.mockResolvedValue({ success: true })
    mocks.list.mockResolvedValue({
      success: true,
      data: [{ entityType: 'person', realName: '张三', fakeName: '晓明' }],
    })
    mocks.lock.mockResolvedValue({ success: false })
    const { result } = renderHook(() => usePrivacyData())
    await waitFor(() => expect(result.current.unlocked).toBe(true))
    act(() => result.current.setPassword('right'))
    await act(async () => {
      await result.current.handleLoad()
    })
    expect(result.current.mappings.length).toBe(1)
    await act(async () => {
      await result.current.handleLock()
    })
    expect(toastMocks.error).toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
    // 主进程未真正锁定 → UI 不得假装已锁
    expect(result.current.unlocked).toBe(true)
    expect(result.current.mappings.length).toBe(1)
  })

  it('success:true → 全量复位(回归锚)', async () => {
    mocks.lock.mockResolvedValue({ success: true })
    const { result } = renderHook(() => usePrivacyData())
    await waitFor(() => expect(result.current.unlocked).toBe(true))
    await act(async () => {
      await result.current.handleLock()
    })
    expect(result.current.unlocked).toBe(false)
    expect(result.current.isInitialized).toBe(false)
    expect(result.current.mappings).toEqual([])
  })
})
