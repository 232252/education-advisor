// =============================================================
// profile-handlers — profile:set 字段类型防呆
// 复现: data.phone 为 number 时原样入库,打印报告 maskPhone 调
// .replace 直接 TypeError。写入边界必须拒绝错误类型的已知字段。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  registerRosterPrivacy: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\tmp-ea-profile-handlers-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

vi.mock('../../src/main/services/profile-service', () => ({
  profileService: { update: mocks.update, get: vi.fn(), set: vi.fn() },
}))

vi.mock('../../src/main/services/profile-import', () => ({
  registerRosterPrivacy: mocks.registerRosterPrivacy,
}))

import { invokeRegisteredHandler } from '../../src/main/ipc/handle'
import { registerProfileHandlers } from '../../src/main/ipc/profile-handlers'

const event = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.update.mockResolvedValue({ success: true })
  mocks.registerRosterPrivacy.mockResolvedValue(undefined)
  registerProfileHandlers()
})

describe('profile:set 字段类型防呆', () => {
  it('phone 为 number → 结构化拒绝,不落库', async () => {
    const r = (await invokeRegisteredHandler('profile:set', event, [
      '张三',
      { phone: 13812345678 },
    ])) as { success: boolean; error?: string }
    expect(r.success).toBe(false)
    expect(r.error).toContain('phone')
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('idCard 为 number → 结构化拒绝,不落库', async () => {
    const r = (await invokeRegisteredHandler('profile:set', event, [
      '张三',
      { idCard: 990000200801011232 },
    ])) as { success: boolean; error?: string }
    expect(r.success).toBe(false)
    expect(r.error).toContain('idCard')
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('合法字符串字段照常写入', async () => {
    const r = (await invokeRegisteredHandler('profile:set', event, [
      '张三',
      { phone: '13812345678', parentName: '张父' },
    ])) as { success: boolean }
    expect(r.success).toBe(true)
    expect(mocks.update).toHaveBeenCalledTimes(1)
  })

  it('未知扩展字段不受类型校验限制', async () => {
    const r = (await invokeRegisteredHandler('profile:set', event, [
      '张三',
      { nickname: '小张', customFlag: 42 },
    ])) as { success: boolean }
    expect(r.success).toBe(true)
    expect(mocks.update).toHaveBeenCalledTimes(1)
  })
})