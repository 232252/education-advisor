// =============================================================
// batch 31 — 考试增删读-改-写须串行化
// createExam/deleteExam 对 exams.json 读-改-写无锁:并发创建读到
// 同一数组,后写整体覆盖先写 → 丢考试。atomicWrite 仅保单次写原子。
// 契约: 并发 createExam 全部保留(串行化读-改-写)。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}academic-lock-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { academicService } from '../../src/main/services/academic-service'

const baseDir = path.join(mocks.userDataDir, 'academics')

describe('academicService — 考试并发写串行化', () => {
  beforeAll(async () => {
    await fsp.mkdir(baseDir, { recursive: true })
  })
  afterAll(async () => {
    await fsp.rm(mocks.userDataDir, { recursive: true, force: true }).catch(() => {})
  })

  it('并发 createExam 5 场 → 全部保留,不互相覆盖', async () => {
    const exams = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        academicService.createExam({
          name: `并发考试${i}`,
          type: 'midterm',
          date: '2026-01-01',
          semester: '2026-1',
          subjects: ['chinese'],
        } as never),
      ),
    )
    expect(exams).toHaveLength(5)
    const listed = await academicService.listExams()
    const names = listed.map((e) => e.name)
    for (let i = 0; i < 5; i++) {
      expect(names).toContain(`并发考试${i}`)
    }
    expect(listed.length).toBeGreaterThanOrEqual(5)
  })
})