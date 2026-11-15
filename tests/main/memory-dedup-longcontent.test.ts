// =============================================================
// batch 41 — 记忆去重对长内容不得永久失效(batch 29 修复引入的回归)
// dedupeKey 用截断前全文,但落盘 content 只留前 500 字;>500 字记忆
// 再次保存时 e.content(500字)===dedupeKey(全文) 永假 → 重复条目不断
// 累积并挤掉旧记忆。契约: 完全相同的长内容再次保存仍去重(deduped=true)。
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
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'eaa-memory-longdedup-'))
  mocks.userDataDir = tmpDir
  fs.mkdirSync(path.join(tmpDir, 'memory'), { recursive: true })
  svc = new MemoryService(path.join(tmpDir, 'memory'))
})

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
})

describe('MemoryService.addEntry — 长内容去重不失效', () => {
  it('完全相同的 >500 字长内容再次保存 → 去重(deduped=true,不累积)', async () => {
    const long = '这是一段超过五百字的记忆内容。'.repeat(40) // >500 字
    expect(long.length).toBeGreaterThan(500)
    const e1 = await svc.addEntry('long', long, 'fact')
    expect(e1.deduped).toBeFalsy()
    const e2 = await svc.addEntry('long', long, 'fact')
    expect(e2.deduped).toBe(true)
    expect(svc.listEntries('long')).toHaveLength(1)
  })

  it('前 500 字相同尾部不同的长内容仍区分(回归锚,batch 29 契约)', async () => {
    const prefix = '事实'.repeat(300) // 600 字
    const e1 = await svc.addEntry('longdiff', prefix + '尾部甲', 'fact')
    const e2 = await svc.addEntry('longdiff', prefix + '尾部乙', 'fact')
    expect(e2.deduped).toBeFalsy()
    expect(e1.id).not.toBe(e2.id)
    expect(svc.listEntries('longdiff')).toHaveLength(2)
  })

  it('短内容完全相同仍去重(回归锚)', async () => {
    const text = '用户偏好简洁回复'
    await svc.addEntry('short', text, 'fact')
    const e2 = await svc.addEntry('short', text, 'fact')
    expect(e2.deduped).toBe(true)
    expect(svc.listEntries('short')).toHaveLength(1)
  })
})