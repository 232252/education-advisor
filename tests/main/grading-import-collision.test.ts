// =============================================================
// batch 51 — importPapers storedName 碰撞 → 静默覆盖页面(数据丢失)
// safeStoredName 把空白/特殊字符折叠为 _ 且只留尾部 120 字符:
// 同批两文件 "a b.jpg"/"a_b.jpg" 净化后同名 → 第二次 copyFile 覆盖
// 第一页,两条 PaperFile 记录指向同一物理文件,批改证据静默损坏。
// 契约: 同批内 storedName 唯一,各页内容完整保留。
// =============================================================

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-collision-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})
afterAll(async () => {
  try {
    await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

async function makeImage(name: string, fill: number): Promise<string> {
  const p = path.join(mocks.userDataDir, name)
  await fsp.writeFile(p, Buffer.alloc(512, fill))
  return p
}

describe('importPapers — 存储名碰撞保护', () => {
  it('净化后同名的两页不互相覆盖,内容各自完整', async () => {
    const task = await gradingService.createTask({ name: '碰撞卷', semester: 's' })
    const p1 = await makeImage('page-a.jpg', 1)
    const p2 = await makeImage('page-b.jpg', 2)
    // 原始名不同,但 safeStoredName 折叠空白后同为 a_b.jpg
    const updated = await gradingService.importPapers(task.id, [
      {
        files: [
          { path: p1, name: 'a b.jpg' },
          { path: p2, name: 'a_b.jpg' },
        ],
      },
    ])
    const paper = updated.papers[updated.papers.length - 1]
    expect(paper.files).toHaveLength(2)
    const [f1, f2] = paper.files
    expect(f1.storedName).not.toBe(f2.storedName)
    const dir = path.join(mocks.userDataDir, 'grading', 'files', task.id)
    const b1 = await fsp.readFile(path.join(dir, f1.storedName))
    const b2 = await fsp.readFile(path.join(dir, f2.storedName))
    expect(b1.every((b) => b === 1)).toBe(true)
    expect(b2.every((b) => b === 2)).toBe(true)
  })

  it('完全同名的两页同样不覆盖', async () => {
    const task = await gradingService.createTask({ name: '同名卷', semester: 's' })
    const p1 = await makeImage('same-1.jpg', 3)
    const p2 = await makeImage('same-2.jpg', 4)
    const updated = await gradingService.importPapers(task.id, [
      {
        files: [
          { path: p1, name: 'scan.jpg' },
          { path: p2, name: 'scan.jpg' },
        ],
      },
    ])
    const paper = updated.papers[updated.papers.length - 1]
    const [f1, f2] = paper.files
    expect(f1.storedName).not.toBe(f2.storedName)
    const dir = path.join(mocks.userDataDir, 'grading', 'files', task.id)
    expect((await fsp.readFile(path.join(dir, f1.storedName))).every((b) => b === 3)).toBe(true)
    expect((await fsp.readFile(path.join(dir, f2.storedName))).every((b) => b === 4)).toBe(true)
  })
})