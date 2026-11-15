// =============================================================
// batch 41 — 记忆读改写须串行化,不得丢条目
// addEntry 同步读文件后 await atomicWrite,无串行锁;await 间隙另一
// 调用读到旧快照,后写者整体覆盖 → 丢新增条目。save_memory 工具与
// memory IPC 可真实并发。契约: 并发两次 addEntry 两条目共存。
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  if (!process.resourcesPath) {
    Object.defineProperty(process, 'resourcesPath', {
      value: require('node:path').join(require('node:os').tmpdir(), 'fake-resources'),
      configurable: true,
    })
  }
  return {
    userDataDir: '',
    getPath: vi.fn((n: string) => (n === 'userData' ? mocks.userDataDir : '')),
    atomicWrite: vi.fn(),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

// 真实 atomicWrite 的可控包裹: 默认透传真实写,测试可插入 deferred  gate
vi.mock('../../src/main/utils/atomic-write', () => ({
  atomicWrite: mocks.atomicWrite,
}))

import { MemoryService } from '../../src/main/services/agent/memory-service'

let tmpDir = ''
let svc: InstanceType<typeof MemoryService>

beforeAll(async () => {
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'eaa-memory-race-'))
  mocks.userDataDir = tmpDir
  fs.mkdirSync(path.join(tmpDir, 'memory'), { recursive: true })
  svc = new MemoryService(path.join(tmpDir, 'memory'))
})

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
})

describe('MemoryService.addEntry — 并发读改写串行化', () => {
  it('两次并发 addEntry 两条目共存(不丢新增)', async () => {
    // 真实写盘透传,但第一次写挂起,让第二次读发生在第一次写落盘前
    const gate = (() => {
      let resolve!: () => void
      const promise = new Promise<void>((r) => (resolve = r))
      return { promise, resolve }
    })()
    let firstWrite = true
    mocks.atomicWrite.mockImplementation(async (file: string, data: string) => {
      if (firstWrite) {
        firstWrite = false
        await gate.promise // 第一次写挂起
      }
      // 真实落盘(直接 fs 写,绕过被 mock 的 atomicWrite)
      fs.writeFileSync(file, data, 'utf-8')
    })

    const p1 = svc.addEntry('race', '记忆甲', 'fact')
    // 让 p1 读到空快照并进入第一次写(挂起)
    await Promise.resolve()
    await Promise.resolve()
    const p2 = svc.addEntry('race', '记忆乙', 'fact')
    await Promise.resolve()
    await Promise.resolve()
    // 放行第一次写
    gate.resolve()
    await Promise.all([p1, p2])

    const entries = svc.listEntries('race')
    const contents = entries.map((e) => e.content)
    expect(contents).toContain('记忆甲')
    expect(contents).toContain('记忆乙')
    expect(entries).toHaveLength(2)
  })
})