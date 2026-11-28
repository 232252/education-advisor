// =============================================================
// batch 169 — importPapers 失败时残留已拷贝的扫描件(磁盘泄漏)
//
// 缺陷:importPapers 逐批逐文件「校验 → copyFile 落盘」,中途任一文件校验失败
// (不支持的类型 / 超过 25MB / 路径为空 / 非法批次)整个调用抛错,但**此前已拷贝
// 的文件留在 files/<taskId>/ 里**:任务 JSON 没落库(内存改动作废),这些物理文件
// 变成孤儿 —— 重试导入会生成新的 paper id 与新文件名,孤儿永久残留,长期把
// 教师数据目录撑大,且删除任务前无处可见。
//
// 契约:忽略/失败路径不得留下未登记的物理文件(已拷贝的尽力回收)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(fileTmpDir(), `grading-orphan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { gradingService } = await import('../../src/main/services/grading/grading-service')

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64, 0x41), Buffer.from([0xff, 0xd9])])

async function makeFile(name: string, data: Buffer = JPEG): Promise<string> {
  const p = path.join(tmpDir, name)
  await fsp.writeFile(p, data)
  return p
}

async function filesUnder(dir: string): Promise<string[]> {
  try {
    return (await fsp.readdir(dir)).sort()
  } catch {
    return []
  }
}

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('importPapers — 失败路径不得留下孤儿扫描件', () => {
  it('后续批次含不支持类型:整体失败且已拷贝文件被回收', async () => {
    const task = await gradingService.createTask({ name: '孤儿清理', semester: 's' })
    const good1 = await makeFile('good1.jpg')
    const good2 = await makeFile('good2.jpg')
    const bad = await makeFile('bad.txt', Buffer.from('not an image'))

    const destDir = path.join(tmpDir, 'grading', 'files', task.id)
    await expect(
      gradingService.importPapers(task.id, [
        { files: [{ path: good1 }, { path: good2 }] },
        { files: [{ path: bad }] },
      ]),
    ).rejects.toThrow('不支持的文件类型')

    expect(await filesUnder(destDir)).toEqual([])
    // 任务未被改动(没有落库任何 paper)
    const reloaded = await gradingService.getTask(task.id)
    expect(reloaded.papers).toEqual([])
  })

  it('批次内文件超限:同上,不残留', async () => {
    const task = await gradingService.createTask({ name: '孤儿清理2', semester: 's' })
    const good = await makeFile('ok.jpg')
    // 用稀疏文件模拟 26MB(超过 25MB 上限),避免真的写 26MB
    const big = await makeFile('big.jpg')
    await fsp.truncate(big, 26 * 1024 * 1024)

    const destDir = path.join(tmpDir, 'grading', 'files', task.id)
    await expect(
      gradingService.importPapers(task.id, [{ files: [{ path: good }, { path: big }] }]),
    ).rejects.toThrow('上限')

    expect(await filesUnder(destDir)).toEqual([])
  })

  it('成功路径回归锚:文件照常落盘且登记进任务', async () => {
    const task = await gradingService.createTask({ name: '正常导入', semester: 's' })
    const f1 = await makeFile('a.jpg')
    const f2 = await makeFile('b.jpg')
    const taskAfter = await gradingService.importPapers(task.id, [{ files: [{ path: f1 }, { path: f2 }] }])
    expect(taskAfter.papers).toHaveLength(1)
    expect(taskAfter.papers[0]?.files).toHaveLength(2)
    const destDir = path.join(tmpDir, 'grading', 'files', task.id)
    expect((await filesUnder(destDir)).length).toBe(2)
  })
})
