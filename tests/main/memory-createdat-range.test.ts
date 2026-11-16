// =============================================================
// batch 77 — 记忆 createdAt 超 Date 值域不得打断 agent 运行
// 缺陷: readMemoryFile 过滤只拦 NaN/Infinity,createdAt=8.64e15+1
// (有限数、超 ±8.64e15 值域)通过过滤,getMemorySection 的
// new Date(e.createdAt).toISOString() 抛 RangeError。getMemorySection
// 在 execution try 块外调用,一条畸形条目令该 agent 每次运行失败且无自愈。
// 契约: 超值域条目被过滤,getMemorySection 不抛错。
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
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'eaa-memory-range-'))
  mocks.userDataDir = tmpDir
  svc = new MemoryService(path.join(tmpDir, 'memory'))
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
})

function seedEntry(agentId: string, createdAt: number): void {
  const dir = path.join(tmpDir, 'memory')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, `${agentId}.json`),
    JSON.stringify({
      version: 1,
      entries: [{ id: 'e1', content: '一条记忆', category: 'fact', createdAt }],
    }),
    'utf-8',
  )
}

describe('MemoryService — createdAt 值域守卫', () => {
  it('createdAt 超 +8.64e15 值域: 条目被过滤,getMemorySection 不抛', () => {
    seedEntry('over-pos', 8.64e15 + 1)
    expect(() => svc.getMemorySection('over-pos')).not.toThrow()
    expect(svc.getMemorySection('over-pos')).toBe('')
    expect(svc.listEntries('over-pos')).toHaveLength(0)
  })

  it('createdAt 超 -8.64e15 值域: 条目被过滤,getMemorySection 不抛', () => {
    seedEntry('over-neg', -8.64e15 - 1)
    expect(() => svc.getMemorySection('over-neg')).not.toThrow()
    expect(svc.listEntries('over-neg')).toHaveLength(0)
  })

  it('合法 createdAt 正常注入(回归锚)', () => {
    seedEntry('valid', Date.now())
    const section = svc.getMemorySection('valid')
    expect(section).toContain('一条记忆')
    expect(svc.listEntries('valid')).toHaveLength(1)
  })

  it('NaN/Infinity createdAt 仍被过滤(回归锚)', () => {
    const dir = path.join(tmpDir, 'memory')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'nan.json'),
      JSON.stringify({ version: 1, entries: [{ id: 'e', content: 'x', category: 'fact', createdAt: null }] }),
      'utf-8',
    )
    expect(svc.listEntries('nan')).toHaveLength(0)
  })
})