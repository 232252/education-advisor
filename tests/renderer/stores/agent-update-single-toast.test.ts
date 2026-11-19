// batch 127 — updateAgent 失败双 toast,具体错误被通用文案覆盖
// 业务失败先 toast.error(result.error) 再 throw;catch 又 toast.error(通用)
// 再 throw → 教师看到的最终提示丢失真实原因(如"名字重复")。
// 契约: 失败仅一条提示且含真实原因;throw 契约保留(batch48)。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ agent: { update: mocks.update, list: vi.fn(), toggle: vi.fn() } }),
}))
vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useAgentStore } from '../../../src/renderer/stores/agent/store'

describe('updateAgent — 失败单提示', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('业务失败仅一条提示且含真实原因(缺陷形态: 双 toast 通用覆盖)', async () => {
    mocks.update.mockResolvedValue({ success: false, error: '名字重复' })
    await expect(useAgentStore.getState().updateAgent('a1', { name: 'x' })).rejects.toThrow()
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.toastError.mock.calls[0]![0]).toContain('名字重复')
  })

  it('网络异常仍提示通用文案(回归锚)', async () => {
    mocks.update.mockRejectedValue(new Error('ipc down'))
    await expect(useAgentStore.getState().updateAgent('a1', { name: 'x' })).rejects.toThrow()
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  it('成功照常提示(回归锚)', async () => {
    mocks.update.mockResolvedValue({ success: true, agents: [], detail: null })
    await useAgentStore.getState().updateAgent('a1', { name: 'x' })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})