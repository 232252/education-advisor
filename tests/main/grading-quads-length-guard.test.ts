// =============================================================
// batch 106 — saveOverlayQuads 长度不校验 → 缺页判"已对齐"
// 只查非空/≤20,不查 quads.length===paper.files.length: 3 页卷存
// 1 个 quad,overlay-align-status .some(q==null) 为 false 显示已对齐,
// 2/3 页无四角仍套打红痕错位。契约: 长度与页数不一致拒绝。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `grading-quads-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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

const QUAD = {
  tl: { x: 0, y: 0 },
  tr: { x: 100, y: 0 },
  br: { x: 100, y: 140 },
  bl: { x: 0, y: 140 },
  source: 'manual',
  confidence: 1,
  imageWidth: 100,
  imageHeight: 140,
} as never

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

describe('saveOverlayQuads — 页数一致性', () => {
  it('3 页卷存 1 个 quad 拒绝(缺陷形态: 缺页判已对齐)', async () => {
    const task = await gradingService.createTask({ name: '四角长度', semester: 's' })
    const imported = await gradingService.importPapers(task.id, [
      {
        files: [
          { path: await makeImage('q-a.jpg') },
          { path: await makeImage('q-b.jpg') },
          { path: await makeImage('q-c.jpg') },
        ],
      },
    ])
    const paperId = imported.papers[0].id
    await expect(
      gradingService.saveOverlayQuads(task.id, paperId, [QUAD]),
    ).rejects.toThrow(/页数|长度|3/)
  })

  it('长度一致照常(回归锚)', async () => {
    const task = await gradingService.createTask({ name: '四角正常', semester: 's' })
    const imported = await gradingService.importPapers(task.id, [
      { files: [{ path: await makeImage('q-ok.jpg') }] },
    ])
    const paperId = imported.papers[0].id
    const updated = await gradingService.saveOverlayQuads(task.id, paperId, [QUAD])
    expect(updated.papers[0].overlayQuads?.length).toBe(1)
  })

  it('null 占位长度一致照常(回归锚)', async () => {
    const task = await gradingService.createTask({ name: '四角占位', semester: 's' })
    const imported = await gradingService.importPapers(task.id, [
      { files: [{ path: await makeImage('q-n1.jpg') }, { path: await makeImage('q-n2.jpg') }] },
    ])
    const paperId = imported.papers[0].id
    const updated = await gradingService.saveOverlayQuads(task.id, paperId, [QUAD, null])
    expect(updated.papers[0].overlayQuads?.length).toBe(2)
  })
})
