// =============================================================
// batch 97 — 批改任务 examDate 零校验 → 发布绕过考试日期门禁
// exam-handlers batch84 已拒非法日期,但 grading create 直赋值
// (任意类型)、update 仅查 typeof string;publish 取 task.examDate
// 直入 examInput → exams.json 落 number/伪日期,渲染端
// sortByDateDesc 对 number 调 localeCompare 抛 TypeError 学业页崩溃。
// 契约: create/update 对非 undefined 的 examDate 用 isRealIsoDate
// 拒收(与考试入口同口径);合法日期与缺省照常。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-date-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { gradingService } from '../../src/main/services/grading/grading-service'

beforeAll(async () => {
  await fsp.mkdir(mocks.tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(mocks.tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('grading createTask — examDate 门禁', () => {
  it.each([
    ['number', 123],
    ['伪历法日期', '2026-02-30'],
    ['非 ISO 文本', '昨天'],
    ['对象', { y: 2026 }],
  ])('examDate 为 %s 时拒绝创建', async (_label, bad) => {
    await expect(
      gradingService.createTask({
        name: '日期穿透',
        semester: 's',
        examDate: bad as never,
      }),
    ).rejects.toThrow(/日期|examDate/)
  })

  it('合法日期与缺省照常(回归锚)', async () => {
    const t1 = await gradingService.createTask({
      name: '合法日期',
      semester: 's',
      examDate: '2026-11-18',
    })
    expect(t1.examDate).toBe('2026-11-18')
    const t2 = await gradingService.createTask({ name: '缺省日期', semester: 's' })
    expect(t2.examDate).toBeUndefined()
  })
})

describe('grading updateTask — examDate 门禁', () => {
  it('伪历法日期更新被拒,原值保留', async () => {
    const task = await gradingService.createTask({
      name: '更新门禁',
      semester: 's',
      examDate: '2026-11-18',
    })
    await expect(
      gradingService.updateTask(task.id, { examDate: '2026-13-99' }),
    ).rejects.toThrow(/日期|examDate/)
    const after = await gradingService.getTask(task.id)
    expect(after.examDate).toBe('2026-11-18')
  })

  it('number 更新被拒(原 typeof 守卫静默忽略,须明确报错)', async () => {
    const task = await gradingService.createTask({ name: '数字更新', semester: 's' })
    await expect(
      gradingService.updateTask(task.id, { examDate: 42 as never }),
    ).rejects.toThrow(/日期|examDate/)
  })

  it('合法更新与清空照常(回归锚)', async () => {
    const task = await gradingService.createTask({ name: '合法更新', semester: 's' })
    const t1 = await gradingService.updateTask(task.id, { examDate: '2026-12-01' })
    expect(t1.examDate).toBe('2026-12-01')
    const t2 = await gradingService.updateTask(task.id, { examDate: undefined })
    expect(t2.examDate).toBeUndefined()
    void path
  })
})