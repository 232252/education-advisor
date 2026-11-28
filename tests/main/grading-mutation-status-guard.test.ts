// =============================================================
// batch 105 — removePaper/appendPaperPages 无 grading 态守卫
// importPapers 有状态守卫,删卷/合并漏网: 批改中经 IPC 删卷即删物理
// 文件,管线读图失败且 savePaperError 对已删卷再抛"试卷不存在"。
// 契约: grading 态删卷/合并拒绝;draft/ready/review 照常。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `grading-guard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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

async function makeImage(name: string): Promise<string> {
  const p = path.join(tmpDir, name)
  await fsp.writeFile(p, Buffer.alloc(256, 1))
  return p
}

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

async function twoPaperTask(name: string) {
  const task = await gradingService.createTask({ name, semester: 's' })
  const imported = await gradingService.importPapers(task.id, [
    { files: [{ path: await makeImage(`${name}-a.jpg`) }] },
    { files: [{ path: await makeImage(`${name}-b.jpg`) }] },
  ])
  return { task, p1: imported.papers[0].id, p2: imported.papers[1].id }
}

describe('removePaper — grading 态守卫', () => {
  it('批改中删卷拒绝(缺陷形态: 物理文件被删管线崩)', async () => {
    const { task, p1 } = await twoPaperTask('删卷守卫')
    await gradingService.setStatus(task.id, 'ready')
    await gradingService.setStatus(task.id, 'grading')
    await expect(gradingService.removePaper(task.id, p1)).rejects.toThrow(/批改|grading/)
    // 试卷与文件仍在
    const after = await gradingService.getTask(task.id)
    expect(after.papers.some((p) => p.id === p1)).toBe(true)
  })

  it('draft 态删卷照常(回归锚)', async () => {
    const { task, p1 } = await twoPaperTask('删卷正常')
    const after = await gradingService.removePaper(task.id, p1)
    expect(after.papers.some((p) => p.id === p1)).toBe(false)
  })
})

describe('appendPaperPages — grading 态守卫', () => {
  it('批改中合并拒绝', async () => {
    const { task, p1, p2 } = await twoPaperTask('合并守卫')
    await gradingService.setStatus(task.id, 'ready')
    await gradingService.setStatus(task.id, 'grading')
    await expect(gradingService.appendPaperPages(task.id, p1, p2)).rejects.toThrow(/批改|grading/)
  })

  it('draft 态合并照常(回归锚)', async () => {
    const { task, p1, p2 } = await twoPaperTask('合并正常')
    const after = await gradingService.appendPaperPages(task.id, p1, p2)
    expect(after.papers.some((p) => p.id === p2)).toBe(false)
    expect(after.papers.find((p) => p.id === p1)?.files.length).toBe(2)
  })
})
