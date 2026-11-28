// =============================================================
// batch 97 — safeStoredName 尾截 120 劈代理对 → 物理文件撞名互覆
// 白名单保留 emoji,slice(-120) 从尾部截取可在开头留孤立低代理:
// 两文件名仅边界处 emoji 不同 → storedName 各含不同孤代理,JSON 判
// 不撞名(batch51 守卫失效),但 Node 写盘孤代理→U+FFFD 物理同名 →
// 后页覆盖前页,扫描图丢失。
// 契约: storedName 无孤立代理项;边界 emoji 不同的两页内容各自完整。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-surrogate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

const LONE_HIGH = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/
const LONE_LOW = /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/

beforeAll(async () => {
  await fsp.mkdir(mocks.tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(mocks.tmpDir, { recursive: true, force: true }).catch(() => {})
})

async function makeSource(tag: string, fill: number): Promise<string> {
  const p = path.join(mocks.tmpDir, `src-${tag}.jpg`)
  await fsp.writeFile(p, Buffer.alloc(512, fill))
  return p
}

describe('importPapers — 存储名码点安全', () => {
  it('尾截边界劈 emoji 的两页: storedName 无孤代理且内容各自完整', async () => {
    const task = await gradingService.createTask({ name: '代理对卷', semester: 's' })
    const p1 = await makeSource('a', 7)
    const p2 = await makeSource('b', 9)
    // 构造: 前缀足够长使 slice(-120) 的切口恰落在 emoji 对中间。
    // 尾段 = emoji(2) + 'x'.repeat(115) + '.jpg'(4) = 121 单元 →
    // slice(-120) 从 emoji 低代理开始 → 开头孤立低代理。
    const tail = `${'x'.repeat(115)}.jpg`
    const name1 = `${'前'.repeat(30)}😀${tail}`
    const name2 = `${'前'.repeat(30)}😁${tail}`
    const updated = await gradingService.importPapers(task.id, [
      {
        files: [
          { path: p1, name: name1 },
          { path: p2, name: name2 },
        ],
      },
    ])
    const paper = updated.papers[updated.papers.length - 1]
    expect(paper.files).toHaveLength(2)
    const [f1, f2] = paper.files
    for (const f of [f1, f2]) {
      expect(LONE_HIGH.test(f.storedName)).toBe(false)
      expect(LONE_LOW.test(f.storedName)).toBe(false)
    }
    expect(f1.storedName).not.toBe(f2.storedName)
    const dir = path.join(mocks.tmpDir, 'grading', 'files', task.id)
    const b1 = await fsp.readFile(path.join(dir, f1.storedName))
    const b2 = await fsp.readFile(path.join(dir, f2.storedName))
    expect(b1.every((b) => b === 7)).toBe(true)
    expect(b2.every((b) => b === 9)).toBe(true)
  })

  it('普通长名尾截照常(回归锚)', async () => {
    const task = await gradingService.createTask({ name: '长名卷', semester: 's' })
    const p1 = await makeSource('c', 5)
    const updated = await gradingService.importPapers(task.id, [
      { files: [{ path: p1, name: `${'名'.repeat(200)}.jpg` }] },
    ])
    const paper = updated.papers[updated.papers.length - 1]
    // storedName = `${paper.id}-${净化名尾截120}`;前缀不在 120 单元预算内
    const sanitized = paper.files[0].storedName.slice(`${paper.id}-`.length)
    expect(sanitized.length).toBeLessThanOrEqual(120)
    expect(paper.files[0].storedName.endsWith('.jpg')).toBe(true)
    // batch205: 整个文件名分量不超过 255 字节 —— Linux 的硬上限。此前净化名按 120 单元
    // 尾截,120 个汉字是 360 字节,加上前缀在 Linux 上 copyFile 直接 ENAMETOOLONG
    // (CI 的 ubuntu job 在这里红了),Windows 数 UTF-16 单元所以一直看不出来。
    expect(Buffer.byteLength(paper.files[0].storedName, 'utf8')).toBeLessThanOrEqual(255)
  })

  it('长中文名撞名加序号后,整个文件名仍在 255 字节内', async () => {
    const task = await gradingService.createTask({ name: '撞名卷', semester: 's' })
    const p1 = await makeSource('d', 3)
    const p2 = await makeSource('e', 4)
    // 净化后同名(空白种类不同 → 都折叠成 _)→ 第二份加 -2 后缀;后缀不得把名字顶出文件系统上限
    const updated = await gradingService.importPapers(task.id, [
      {
        files: [
          { path: p1, name: `${'名'.repeat(200)} a.jpg` },
          { path: p2, name: `${'名'.repeat(200)}\ta.jpg` },
        ],
      },
    ])
    const paper = updated.papers[updated.papers.length - 1]
    expect(paper.files).toHaveLength(2)
    expect(paper.files[0].storedName).not.toBe(paper.files[1].storedName)
    for (const f of paper.files) {
      expect(Buffer.byteLength(f.storedName, 'utf8')).toBeLessThanOrEqual(255)
      expect(f.storedName.endsWith('.jpg')).toBe(true)
    }
    expect(paper.files[1].storedName).toMatch(/-2\.jpg$/)
  })
})