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

// batch250:「加载完成前读不到」是 keystore 的既定行为(上面三例正靠它保证用户刚写的新值不被
// 磁盘旧值盖掉)。可对「程序自己铸出来的值」这是反的——WebUI 令牌:加载完成前读到空,若据此铸一枚
// 新令牌写回去,磁盘上的旧令牌就再也读不回来(教师手机上存的链接全部失效)。调用方要能分清
// 「还没读到」与「没有」:loaded 标志同步可查。
describe('keystore — loaded 标志', () => {
  it('构造后为 false,加载落定后为 true(文件不存在也算落定)', async () => {
    const svc = await freshService()
    expect(svc.loaded).toBe(false)
    await svc.ready()
    expect(svc.loaded).toBe(true)
  })

  it('加载完成前读到的 secret 是空;此时写回的同名值会盖掉磁盘上的旧值(前提)', async () => {
    const OLD = 'O'.repeat(43)
    const NEW = 'N'.repeat(43)
    const old = Buffer.from(
      `enc:${Buffer.from(JSON.stringify({ '__secret__:webui-access-token': OLD })).toString('base64')}`,
    )
    await fsp.writeFile(path.join(state.dir, 'keystore.enc'), old)
    const svc = await freshService()
    expect(svc.loaded).toBe(false)
    expect(svc.getSecret('webui-access-token')).toBeUndefined()
    // webui-service 改前就是在这一刻(读到空)铸新令牌写回去的
    svc.setSecret('webui-access-token', NEW)
    await svc.ready()
    expect(svc.loaded).toBe(true)
    expect(svc.getSecret('webui-access-token')).toBe(NEW)
  })
})