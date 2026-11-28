// =============================================================
// keystore — load 未完成即 setApiKey 不得丢新密钥
//
// 缺陷: load 成功路径用磁盘旧值覆盖刚写入的新 key;
// 解密失败路径 cache.clear() 直接抹掉新 key → save 落盘旧值/空值。
// 契约: load 只补磁盘有而缓存没有的键;解密失败不清用户新写入。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  dir: '',
  decryptFails: false,
}))

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? state.dir : '') },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain).toString('base64')}`),
    decryptString: (buf: Buffer) => {
      if (state.decryptFails) throw new Error('DPAPI key lost')
      const s = buf.toString()
      if (!s.startsWith('enc:')) throw new Error('bad format')
      return Buffer.from(s.slice(4), 'base64').toString('utf-8')
    },
  },
}))

const tmpBase = path.join(fileTmpDir(), `keystore-race-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

beforeEach(async () => {
  state.dir = path.join(tmpBase, `case-${Math.random().toString(36).slice(2, 8)}`)
  state.decryptFails = false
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

describe('keystore — 加载期写入', () => {
  it('磁盘有旧值:load 完成前写入的新 key 不被旧值覆盖', async () => {
    // 预置旧密钥文件
    const old = Buffer.from(
      `enc:${Buffer.from(JSON.stringify({ openai: 'sk-OLD' })).toString('base64')}`,
    )
    await fsp.writeFile(path.join(state.dir, 'keystore.enc'), old)

    const svc = await freshService()
    // load 尚未完成即写入新 key
    svc.setApiKey('openai', 'sk-NEW')
    await svc.ready()
    await svc.flush()

    expect(svc.getApiKey('openai')).toBe('sk-NEW')
    // 落盘的也必须是新值
    const onDisk = JSON.parse(
      Buffer.from(
        (await fsp.readFile(path.join(state.dir, 'keystore.enc'))).toString().slice(4),
        'base64',
      ).toString('utf-8'),
    ) as Record<string, string>
    expect(onDisk.openai).toBe('sk-NEW')
  })

  it('解密失败:load 不得抹掉用户刚写入的新 key', async () => {
    await fsp.writeFile(path.join(state.dir, 'keystore.enc'), Buffer.from('garbage-not-enc'))
    state.decryptFails = true

    const svc = await freshService()
    svc.setApiKey('openai', 'sk-NEW')
    await svc.ready()
    await svc.flush()

    expect(svc.getApiKey('openai')).toBe('sk-NEW')
    expect(svc.getLastError()).toContain('decryption')
  })

  it('正常加载:磁盘旧键仍被读入(不回归)', async () => {
    const old = Buffer.from(
      `enc:${Buffer.from(JSON.stringify({ anthropic: 'sk-ant' })).toString('base64')}`,
    )
    await fsp.writeFile(path.join(state.dir, 'keystore.enc'), old)
    const svc = await freshService()
    await svc.ready()
    expect(svc.getApiKey('anthropic')).toBe('sk-ant')
  })
})