// =============================================================
// batch 59 — deleteTask 绕过 withTaskLock → 已删任务复活
// 删除直接 rm 任务 JSON/文件目录,不进按任务串行的写队列:
// 与进行中的 importPapers 并发时,导入末尾 atomicWrite 重建任务 JSON
// 且 mkdir 重建文件目录 → 教师删除的任务"复活",列表再现幽灵任务。
// 契约: deleteTask 排队等待在途写操作完成后再删,最终任务不复活。
// =============================================================

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}grading-delete-race-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

/** 轮询等待条件成立(真实 fs I/O 需要宏任务推进,纯微任务 flush 不够) */
async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.stat(p)
    return true
  } catch {
    return false
  }
}

describe('deleteTask — 与在途导入串行化', () => {
  it('导入进行中删除: 等待导入完成后删,任务不复活', async () => {
    const task = await gradingService.createTask({ name: '删除竞态', semester: 's' })
    // 源图片放独立目录 — 缺陷形态下 deleteTask 会 rm 掉 userData 内散文件,
    // 若源图也在其中会以 ENOENT 崩溃而非"任务复活",打不中核心断言。
    const srcDir = path.join(mocks.userDataDir, 'src-images')
    await fsp.mkdir(srcDir, { recursive: true })
    const img = path.join(srcDir, 'race-page.jpg')
    await fsp.writeFile(img, Buffer.alloc(512, 7))

    // 受控 copyFile: 导入挂在拷贝阶段(锁内),删除此刻发起
    let releaseCopy: (() => void) | null = null
    const realCopy = fsp.copyFile
    const copySpy = vi.spyOn(fsp, 'copyFile').mockImplementationOnce(async (...args) => {
      await new Promise<void>((r) => {
        releaseCopy = r
      })
      return realCopy(...(args as Parameters<typeof realCopy>))
    })

    try {
      const importing = gradingService.importPapers(task.id, [{ files: [{ path: img }] }])
      // 导入已进入锁内并挂在 copyFile(真实 fs I/O 须宏任务轮询)
      await waitFor(() => releaseCopy !== null)

      const deleting = gradingService.deleteTask(task.id)
      await flush()

      // 释放拷贝 → 导入完成落盘 → 删除随后执行
      releaseCopy?.()
      await importing
      await deleting
      copySpy.mockRestore()

      const taskJson = path.join(mocks.userDataDir, 'grading', 'tasks', `${task.id}.json`)
      const filesDir = path.join(mocks.userDataDir, 'grading', 'files', task.id)
      expect(await exists(taskJson)).toBe(false)
      expect(await exists(filesDir)).toBe(false)
    } finally {
      copySpy.mockRestore()
    }
  })
})