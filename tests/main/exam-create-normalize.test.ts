// batch 121 — createExam 两处入口缺陷
// ①date 按 trim 校验却按原值落盘:' 2026-05-01' 字典序恒排最前,
//   区间键/eaa.range 收带空格日期被拒 → 操行对比静默消失;
// ②subjects 接受空串元素,与 batch100 服务层「subjectId 必须非空」背离,
//   空科目考试建成后该科永远无法录分。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-exam-norm') : '')),
  createExam: vi.fn(),
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; error?: string }>>(),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))
vi.mock('../../src/main/services/academic-service', () => ({
  academicService: {
    createExam: mocks.createExam,
    deleteExam: vi.fn(),
    listExams: vi.fn(async () => []),
  },
}))
vi.mock('../../src/main/ipc/academic/cache', () => ({
  invalidateOnExamsWrite: vi.fn(),
  academicCache: { invalidate: vi.fn() },
}))
vi.mock('../../src/main/ipc/handle', () => ({
  // 还原真实 handleIpc 的抛错→{success:false,error} 信封契约
  handleIpc: (channel: string, fn: (e: unknown, ...args: unknown[]) => Promise<{ success: boolean; error?: string }>) => {
    mocks.handlers.set(channel, async (e: unknown, ...args: unknown[]) => {
      try {
        return await fn(e, ...args)
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
  },
}))

import { registerAcademicExamHandlers } from '../../src/main/ipc/academic/exam-handlers'
import * as IPC from '../../src/shared/ipc-channels'

const baseExam = {
  name: '期中',
  date: '2026-05-01',
  subjects: ['math'],
  type: 'midterm',
  semester: '2026春',
}

describe('createExam — 入口归一', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerAcademicExamHandlers()
    mocks.createExam.mockImplementation(async (exam: { name: string }) => ({ id: 'ex1', ...exam }))
  })

  it('date 首尾空格落盘前归一(缺陷形态: 原值落盘排序错乱)', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, { ...baseExam, date: '  2026-05-01  ' })
    expect(r.success).toBe(true)
    expect(mocks.createExam.mock.calls[0]![0].date).toBe('2026-05-01')
  })

  it('subjects 空串元素拒绝(缺陷形态: 空科目考试无法录分)', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, { ...baseExam, subjects: [''] })
    expect(r.success).toBe(false)
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('subjects 对象 id 空串同样拒绝', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, { ...baseExam, subjects: [{ id: '  ' }] })
    expect(r.success).toBe(false)
  })

  it('合法考试照常(回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, baseExam)
    expect(r.success).toBe(true)
  })
})