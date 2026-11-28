// =============================================================
// batch 75 — keystore 启动窗口内删除密钥不得"复活"(数据安全)
// 缺陷: load 只防 set(!cache.has 才补),没防 delete。deleteApiKey/
// deleteSecret 在 load 完成前调用时缓存尚空 → 删除为空操作;随后 load
// 按 !cache.has(key) 把磁盘旧键补回,save 再写回磁盘。用户启动后立即
// 删除泄露/作废的 API Key,密钥静默恢复并继续被使用。
// 契约: load 前删除的键须记 tombstone,load 补键时跳过,落盘无该键。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dir: '' }))

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? state.dir : '') },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain).toString('base64')}`),
    decryptString: (buf: Buffer) => {
      const s = buf.toString()
      if (!s.startsWith('enc:')) throw new Error('bad format')
      return Buffer.from(s.slice(4), 'base64').toString('utf-8')
    },
  },
}))

const tmpBase = path.join(fileTmpDir(), `keystore-del-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

beforeEach(async () => {
  state.dir = path.join(tmpBase, `case-${Math.random().toString(36).slice(2, 8)}`)
  await fsp.mkdir(state.dir, { recursive: true })
  vi.resetModules()
})

afterEach(async () => {
  try {
    await fsp.rm(tmpBase, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

async function freshService() {
  const mod = await import('../../src/main/services/keystore-service')
  return mod.keystoreService
}

async function readDisk(dir: string): Promise<Record<string, string>> {
  const buf = await fsp.readFile(path.join(dir, 'keystore.enc'))
  return JSON.parse(Buffer.from(buf.toString().slice(4), 'base64').toString('utf-8')) as Record<
    string,
    string
  >
}

function seedDisk(keys: Record<string, string>): Promise<void> {
  const enc = Buffer.from(`enc:${Buffer.from(JSON.stringify(keys)).toString('base64')}`)
  return fsp.writeFile(path.join(state.dir, 'keystore.enc'), enc)
}

describe('keystore — 加载期删除不得复活', () => {
  it('load 完成前 deleteApiKey: 内存与磁盘均无该键', async () => {
    await seedDisk({ openai: 'sk-LEAKED', anthropic: 'sk-ant' })
    const svc = await freshService()
    // load 尚未完成即删除泄露的 key
    svc.deleteApiKey('openai')
    await svc.ready()
    await svc.flush()

    expect(svc.getApiKey('openai')).toBeUndefined()
    const onDisk = await readDisk(state.dir)
    expect(onDisk.openai).toBeUndefined()
    // 其他键不受影响
    expect(svc.getApiKey('anthropic')).toBe('sk-ant')
    expect(onDisk.anthropic).toBe('sk-ant')
  })

  it('load 完成前 deleteSecret: 内存与磁盘均无该密钥', async () => {
    await seedDisk({ '__secret__:feishu': 'old-secret', openai: 'sk-x' })
    const svc = await freshService()
    svc.deleteSecret('feishu')
    await svc.ready()
    await svc.flush()

    expect(svc.getSecret('feishu')).toBeUndefined()
    const onDisk = await readDisk(state.dir)
    expect(onDisk['__secret__:feishu']).toBeUndefined()
    expect(onDisk.openai).toBe('sk-x')
  })

  it('load 完成后删除照常生效(回归锚)', async () => {
    await seedDisk({ openai: 'sk-old' })
    const svc = await freshService()
    await svc.ready()
    svc.deleteApiKey('openai')
    await svc.flush()
    expect(svc.getApiKey('openai')).toBeUndefined()
    const onDisk = await readDisk(state.dir)
    expect(onDisk.openai).toBeUndefined()
  })

  it('删除后再写入同键: 新值生效不被 tombstone 误挡(回归锚)', async () => {
    await seedDisk({ openai: 'sk-OLD' })
    const svc = await freshService()
    svc.deleteApiKey('openai')
    svc.setApiKey('openai', 'sk-NEW')
    await svc.ready()
    await svc.flush()
    expect(svc.getApiKey('openai')).toBe('sk-NEW')
    const onDisk = await readDisk(state.dir)
    expect(onDisk.openai).toBe('sk-NEW')
  })
})