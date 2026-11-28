// =============================================================
// batch 106 — 跨次导入 batchTag 重置 → 续页串卷(数据安全)
// expandImportBatches 每次调用 batchSeq 归零: review/ready 态二次
// importPapers 补录产出与首次相同的逻辑名 b1-scan-p1.jpg,
// identify pageOwners base::page 键跨导入碰撞,新班空身份续页并入
// 旧班同名卷 → 他人试卷被按旧生批改。
// 契约: 补录导入的逻辑名前缀与任务既有文件不碰撞。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `grading-cross-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
const { parsePageKey } = await import('../../src/main/services/grading/identify-papers')

// 假 PDF: %PDF 头 + 填充 JPEG(SOI/EOI) + %%EOF,openPdf 恒失败走抽 JPEG 兜底
async function makeFakePdf(name: string): Promise<string> {
  const p = path.join(tmpDir, name)
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff]),
    Buffer.alloc(9000, 0x41),
    Buffer.from([0xff, 0xd9]),
  ])
  await fsp.writeFile(p, Buffer.concat([Buffer.from('%PDF-1.4\n'), jpeg, Buffer.from('\n%%EOF')]))
  return p
}

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('importPapers — 跨次导入逻辑名唯一', () => {
  it('二次补录同名 PDF 的页键与首次不碰撞(缺陷形态: b1 重置同键)', async () => {
    const task = await gradingService.createTask({ name: '跨次导入', semester: 's' })
    const pdf = await makeFakePdf('scan.pdf')
    const first = await gradingService.importPapers(task.id, [{ files: [{ path: pdf }] }])
    const firstKeys = first.papers
      .flatMap((p) => p.files.map((f) => parsePageKey(f.name)))
      .filter((k): k is { base: string; page: number } => k !== null)
      .map((k) => `${k.base}::${k.page}`)
    expect(firstKeys.length).toBeGreaterThan(0)

    // 补录: 同名 PDF 第二次导入
    const second = await gradingService.importPapers(task.id, [{ files: [{ path: pdf }] }])
    const newPapers = second.papers.slice(first.papers.length)
    const secondKeys = newPapers
      .flatMap((p) => p.files.map((f) => parsePageKey(f.name)))
      .filter((k): k is { base: string; page: number } => k !== null)
      .map((k) => `${k.base}::${k.page}`)
    expect(secondKeys.length).toBeGreaterThan(0)
    for (const key of secondKeys) {
      expect(firstKeys).not.toContain(key)
    }
  })
})
