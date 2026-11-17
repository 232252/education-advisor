// =============================================================
// batch 91 — Excel 导入链路「考号」不得丢失
// 缺陷: 预览行带 examNumber,但 import-excel handler 构造档案补丁时
// 未转发 → 档案考号永不落盘,成绩按考号匹配静默失败,
// 隐私引擎也漏登考号实体(batch48 只修了 agent 链路,UI 入口漏网)。
// 契约: import-excel 必须把 examNumber 传入档案补丁,并随补丁进入隐私登记。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  eaaExecute: vi.fn(async () => ({ success: true, data: null, stderr: '', exitCode: 0 })),
  invalidate: vi.fn(),
  applyProfile: vi.fn(async () => ({ written: true })),
  registerPrivacy: vi.fn(async () => ({ registered: 0, skippedLocked: true })),
}))

vi.mock('electron', () => ({
  ipcMain: { handle: mocks.handle, on: vi.fn() },
  app: { getPath: () => process.env.TEMP ?? '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.eaaExecute },
}))
vi.mock('../../src/main/services/class-service', () => ({
  classService: { list: () => [] },
}))
vi.mock('../../src/main/ipc/eaa/cache', () => ({
  invalidateStudentsCacheNow: mocks.invalidate,
}))
vi.mock('../../src/main/services/profile-import', () => ({
  applyStudentRosterProfile: mocks.applyProfile,
  registerRosterPrivacy: mocks.registerPrivacy,
  isAlreadyExistsError: () => false,
}))

import * as IPC from '../../src/shared/ipc-channels'
import { invokeRegisteredHandler } from '../../src/main/ipc/handle'
import { registerStudentExcelHandlers } from '../../src/main/ipc/students/excel-import-handlers'

const fakeEvent = {
  sender: { send: vi.fn(), isDestroyed: () => false },
} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.eaaExecute.mockResolvedValue({ success: true, data: null, stderr: '', exitCode: 0 })
  mocks.applyProfile.mockResolvedValue({ written: true })
  mocks.registerPrivacy.mockResolvedValue({ registered: 0, skippedLocked: true })
  registerStudentExcelHandlers()
})

describe('students:import-excel — 考号转发', () => {
  it('examNumber 传入档案补丁(与学号并存)', async () => {
    const result = (await invokeRegisteredHandler(IPC.IPC_STUDENTS_IMPORT_EXCEL, fakeEvent, [
      {
        rows: [
          { row: 2, name: '张三', classId: null, studentId: 'S-001', examNumber: 'EX-2026-001' },
        ],
      },
    ])) as { success: boolean; imported: number }

    expect(result.success).toBe(true)
    expect(result.imported).toBe(1)
    expect(mocks.applyProfile).toHaveBeenCalledTimes(1)
    const [name, patch] = mocks.applyProfile.mock.calls[0] as unknown as [
      string,
      { examNumber?: string; studentNumber?: string },
    ]
    expect(name).toBe('张三')
    expect(patch.examNumber).toBe('EX-2026-001')
    expect(patch.studentNumber).toBe('S-001')
  })

  it('考号随补丁进入隐私登记 items', async () => {
    await invokeRegisteredHandler(IPC.IPC_STUDENTS_IMPORT_EXCEL, fakeEvent, [
      { rows: [{ row: 2, name: '李四', classId: null, examNumber: 'EX-2026-002' }] },
    ])
    expect(mocks.registerPrivacy).toHaveBeenCalledTimes(1)
    const items = mocks.registerPrivacy.mock.calls[0][0] as Array<{
      name: string
      patch: { examNumber?: string }
    }>
    expect(items).toHaveLength(1)
    expect(items[0].patch.examNumber).toBe('EX-2026-002')
  })

  it('无考号行不受影响(回归锚)', async () => {
    const result = (await invokeRegisteredHandler(IPC.IPC_STUDENTS_IMPORT_EXCEL, fakeEvent, [
      { rows: [{ row: 2, name: '王五', classId: null, studentId: 'S-003' }] },
    ])) as { success: boolean; imported: number }
    expect(result.imported).toBe(1)
    const [, patch] = mocks.applyProfile.mock.calls[0] as unknown as [
      string,
      { examNumber?: string; studentNumber?: string },
    ]
    expect(patch.examNumber).toBeUndefined()
    expect(patch.studentNumber).toBe('S-003')
  })
})