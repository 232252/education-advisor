// batch 130 — createExam 空白名放行(cron:add 同型漏网)
// 仅 !exam.name || typeof 校验,'   ' 通过且原样落盘 → 学业页无名考试。
// date/subjects 已有 trim 校验(batch121),name 漏网。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-exam-blank') : '')),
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

describe('createExam — 空白名拒绝', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    registerAcademicExamHandlers()
    mocks.createExam.mockImplementation(async (exam: { name: string }) => ({ id: 'ex1', ...exam }))
  })

  it.each(['   ', '\t'])('name=%j 拒绝(缺陷形态: 无名考试落盘)', async (bad) => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, { ...baseExam, name: bad })
    expect(r.success).toBe(false)
    expect(mocks.createExam).not.toHaveBeenCalled()
  })

  it('首尾空格归一落盘(一致性)', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, { ...baseExam, name: '  期中  ' })
    expect(r.success).toBe(true)
    expect(mocks.createExam.mock.calls[0]![0].name).toBe('期中')
  })

  it('合法名称照常(回归锚)', async () => {
    const h = mocks.handlers.get(IPC.IPC_ACADEMIC_CREATE_EXAM)!
    const r = await h(null, baseExam)
    expect(r.success).toBe(true)
  })
})