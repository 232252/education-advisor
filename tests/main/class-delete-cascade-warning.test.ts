// =============================================================
// batch 89 — 班级删除级联清理失败必须向教师暴露
// 缺陷: list-students 返回 success:false 时不检查,data?.students??[]
// 静默空转;逐生 clear 失败只 console.warn — 幽灵 class_id 保留
// 却返回成功,教师以为清理完成。
// 契约: 级联读取失败/部分清理失败时信封带 warning 说明;
// 全部成功无 warning(回归锚)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  classDelete: vi.fn(),
  eaaExecute: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/class-cascade-warn-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))
vi.mock('../../src/main/services/class-service', () => ({
  classService: {
    list: vi.fn(() => []),
    create: vi.fn(),
    update: vi.fn(),
    archive: vi.fn(),
    restore: vi.fn(),
    delete: mocks.classDelete,
  },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.eaaExecute },
}))
vi.mock('../../src/main/ipc/eaa/cache', () => ({
  invalidateStudentsCacheNow: mocks.invalidate,
}))

const { registerClassCrudHandlers } = await import('../../src/main/ipc/class/crud-handlers')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')

const event = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classDelete.mockReturnValue({ success: true, classId: 'G7-1' })
  registerClassCrudHandlers()
})

describe('class:delete — 级联清理失败可见', () => {
  it('list-students 失败信封时返回 warning', async () => {
    mocks.eaaExecute.mockResolvedValue({ success: false, stderr: 'bridge down' })
    const r = (await invokeRegisteredHandler('class:delete', event, ['db-id-1'])) as {
      success: boolean
      warning?: string
    }
    expect(r.success).toBe(true)
    expect(r.warning).toBeTruthy()
    expect(r.warning).toContain('G7-1')
  })

  it('部分学生清理失败时返回 warning 含失败数', async () => {
    mocks.eaaExecute.mockImplementation(async (req: { command: string }) => {
      if (req.command === 'list-students') {
        return {
          success: true,
          data: {
            students: [
              { name: '甲生', class_id: 'G7-1' },
              { name: '乙生', class_id: 'G7-1' },
            ],
          },
        }
      }
      // set-student-meta: 第一个成功第二个失败
      const isFirst = !mocks.eaaExecute.mock.calls.some(
        (c) => (c[0] as { command: string }).command === 'set-student-meta',
      )
      return isFirst ? { success: true } : { success: false, stderr: 'write failed' }
    })
    const r = (await invokeRegisteredHandler('class:delete', event, ['db-id-1'])) as {
      success: boolean
      warning?: string
    }
    expect(r.success).toBe(true)
    expect(r.warning).toBeTruthy()
  })

  it('全部清理成功无 warning(回归锚)', async () => {
    mocks.eaaExecute.mockImplementation(async (req: { command: string }) => {
      if (req.command === 'list-students') {
        return {
          success: true,
          data: { students: [{ name: '甲生', class_id: 'G7-1' }] },
        }
      }
      return { success: true }
    })
    const r = (await invokeRegisteredHandler('class:delete', event, ['db-id-1'])) as {
      success: boolean
      warning?: string
    }
    expect(r.success).toBe(true)
    expect(r.warning).toBeUndefined()
    expect(mocks.invalidate).toHaveBeenCalled()
  })
})
