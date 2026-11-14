// =============================================================
// class:assign — 整批预校验,非法名不得造成部分写入
// 旧实现在写循环内逐个 sanitizeName: ['张三','李/四'] 会先把
// 张三写入 EAA 再抛错,返回 {success:false} 不含明细且缓存不失效。
// 期望: 写前整批校验,非法名零写入即拒。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  classList: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute },
}))
vi.mock('../../src/main/services/class-service', () => ({
  classService: { list: mocks.classList },
}))
vi.mock('../../src/main/ipc/eaa/cache', () => ({
  invalidateStudentsCacheNow: mocks.invalidate,
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/class-assign-validation-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerClassAssignHandlers } = await import('../../src/main/ipc/class/assign-handlers')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')

const event = { sender: { send: vi.fn() } } as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classList.mockReturnValue([{ class_id: 'G7-3' }])
  mocks.execute.mockResolvedValue({ success: true, stderr: '' })
  registerClassAssignHandlers()
})

describe('class:assign — 整批预校验', () => {
  it('含非法名时零写入即拒,不得部分写入', async () => {
    const r = (await invokeRegisteredHandler('class:assign', event, [
      { class_id: 'G7-3', student_names: ['张三', '李/四'] },
    ])) as { success: boolean; error?: string }
    expect(r.success).toBe(false)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('全部合法名正常写入并失效缓存', async () => {
    const r = (await invokeRegisteredHandler('class:assign', event, [
      { class_id: 'G7-3', student_names: ['张三', '李四'] },
    ])) as { success: boolean; assigned?: number }
    expect(r.success).toBe(true)
    expect(r.assigned).toBe(2)
    expect(mocks.execute).toHaveBeenCalledTimes(2)
    expect(mocks.invalidate).toHaveBeenCalled()
  })
})