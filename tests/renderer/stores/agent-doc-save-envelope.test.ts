// batch 130 — saveSoul/saveRules 渲染层信封漏检,保存失败静默"成功"
// await setDoc 后不查 res.success;主进程对非法 id 返回 {success:false}
// (resolve 不 reject),写失败仍刷新详情无 toast 不抛错,教师以为已保存。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  setSoul: vi.fn(),
  setRules: vi.fn(),
  get: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    agent: { setSoul: mocks.setSoul, setRules: mocks.setRules, get: mocks.get },
  }),
}))
vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useAgentStore } from '../../../src/renderer/stores/agent/store'

describe('saveSoul/saveRules — 失败信封', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.get.mockResolvedValue({ id: 'a1', soul: 'x' })
    useAgentStore.setState({ selectedAgentId: 'a1' } as never)
  })

  it('setSoul 返回 success:false 时抛错并提示(缺陷形态: 静默成功)', async () => {
    mocks.setSoul.mockResolvedValue({ success: false, error: '非法 id' })
    await expect(useAgentStore.getState().saveSoul('a1', '内容')).rejects.toThrow()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it('setRules 返回 success:false 同样抛错', async () => {
    mocks.setRules.mockResolvedValue({ success: false, error: '磁盘满' })
    await expect(useAgentStore.getState().saveRules('a1', '规则')).rejects.toThrow()
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('成功照常刷新详情(回归锚)', async () => {
    mocks.setSoul.mockResolvedValue({ success: true })
    await useAgentStore.getState().saveSoul('a1', '内容')
    expect(mocks.get).toHaveBeenCalledWith('a1')
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})