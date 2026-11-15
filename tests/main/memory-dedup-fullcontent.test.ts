// =============================================================
// batch 29 — 记忆去重须在截断前按完整内容判定
// 原实现先 slice(0,500) 再算去重键:两条前 500 字相同、尾部不同的
// 长记忆被误判重复,第二条静默丢弃(事实丢失)。
// 契约: 前 500 字相同但完整内容不同 → 两条都保留(非去重)。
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
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

import { MemoryService } from '../../src/main/services/agent/memory-service'

let tmpDir = ''
let svc: InstanceType<typeof MemoryService>

beforeAll(async () => {
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'eaa-memory-dedup-'))
  mocks.userDataDir = tmpDir
  svc = new MemoryService(path.join(tmpDir, 'memory'))
})

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
})

describe('MemoryService.addEntry — 截断前全量去重', () => {
  it('前 500 字相同尾部不同的两条长记忆 → 都保留,不误判重复', async () => {
    const prefix = '事实'.repeat(300) // 600 字,前 500 字两条相同
    const a = prefix + '尾部甲'
    const b = prefix + '尾部乙'
    const e1 = await svc.addEntry('main', a, 'fact')
    const e2 = await svc.addEntry('main', b, 'fact')
    expect(e2.deduped).toBeFalsy()
    expect(e1.id).not.toBe(e2.id)
    expect(svc.listEntries('main')).toHaveLength(2)
  })

  it('完全相同内容仍去重(刷新时间戳,不新增)', async () => {
    const text = '用户偏好简洁回复'
    await svc.addEntry('dup', text, 'fact')
    const e2 = await svc.addEntry('dup', text, 'fact')
    expect(e2.deduped).toBe(true)
    expect(svc.listEntries('dup')).toHaveLength(1)
  })
})