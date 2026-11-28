// =============================================================
// batch 105 — listTasks 放行 {} 拖垮批改页(batch51 漏网)
// 形状校验只查"对象非数组",{} 入列 → GradingPage task.papers.length
// TypeError 整页崩。契约: 缺 id/name/papers 数组的畸形任务文件不入列;
// 合法任务照常。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `grading-list-empty-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { gradingService } = await import('../../src/main/services/grading/grading-service')
const { getAppPaths } = await import('../../src/main/services/paths')

const tasksDir = path.join(getAppPaths().gradingDir, 'tasks')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('listTasks — 畸形任务文件', () => {
  it('{} 与缺 papers 的对象不入列(缺陷形态: 入列后渲染端崩)', async () => {
    const ok = await gradingService.createTask({ name: '合法任务', semester: 's' })
    await fsp.mkdir(tasksDir, { recursive: true })
    await fsp.writeFile(path.join(tasksDir, 'grading-empty.json'), '{}', 'utf-8')
    await fsp.writeFile(
      path.join(tasksDir, 'grading-nopapers.json'),
      JSON.stringify({ id: 'grading-x', name: '缺papers', updatedAt: '2026-11-18' }),
      'utf-8',
    )
    const list = await gradingService.listTasks()
    expect(list.some((t) => t.id === ok.id)).toBe(true)
    for (const t of list) {
      expect(Array.isArray(t.papers)).toBe(true)
      expect(typeof t.id).toBe('string')
      expect(typeof t.name).toBe('string')
    }
    expect(list.length).toBe(1)
  })
})
