// batch 133 — createExam semester 零校验(IPC 漏网)
// name/date/subjects 逐批加了校验,semester 直接透传;semester:42/缺省
// 落盘后 listExams(semester) 严格 === 永远筛不到该考试,静默消失。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-exam-sem') : '')),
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

describe('createExam — semester 校验', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerAcademicExamHandlers()
    mocks.createExam.mockImplementation(async (exam: { name: string }) => ({ id: 'ex1', ...exam }))
  })

  it.each([42, null, {}, '   '])('semester=%j 拒绝(缺陷形态: 落盘后筛不到)', async (bad) => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, { ...baseExam, semester: bad })
    expect(r.success).toBe(false)
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('缺省 semester 拒绝', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const { semester: _s, ...rest } = baseExam
    const r = await h(null, rest)
    expect(r.success).toBe(false)
  })

  it('首尾空格归一落盘(一致性)', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, { ...baseExam, semester: '  2026春  ' })
    expect(r.success).toBe(true)
    expect(mocks.createExam.mock.calls[0]![0].semester).toBe('2026春')
  })

  it('合法学期照常(回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, baseExam)
    expect(r.success).toBe(true)
  })
})