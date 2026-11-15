// =============================================================
// batch 51 — listTasks 对非对象 JSON 文件不容错
// 任务文件内容为合法 JSON 但非对象(null/123/[])时 parse 成功入列,
// try 外的 sort 读 a.updatedAt 抛 TypeError → 整个任务列表加载失败。
// 契约: 坏文件跳过,有效任务正常返回(口径同 academic-service)。
// =============================================================

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-badtask-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
}))

import { gradingService } from '../../src/main/services/grading/grading-service'

const tasksDir = path.join(mocks.userDataDir, 'grading', 'tasks')

beforeAll(async () => {
  await fsp.mkdir(tasksDir, { recursive: true })
})
afterAll(async () => {
  try {
    await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

describe('listTasks — 坏文件容错', () => {
  it('null/数字/数组内容的任务文件被跳过,有效任务正常返回', async () => {
    const good = await gradingService.createTask({ name: '有效卷', semester: 's' })
    await fsp.writeFile(path.join(tasksDir, 'grading-bad-null.json'), 'null')
    await fsp.writeFile(path.join(tasksDir, 'grading-bad-num.json'), '123')
    await fsp.writeFile(path.join(tasksDir, 'grading-bad-arr.json'), '[]')
    const list = await gradingService.listTasks()
    expect(list.map((t) => t.id)).toContain(good.id)
    expect(list.every((t) => t && typeof t === 'object' && !Array.isArray(t))).toBe(true)
  })
})