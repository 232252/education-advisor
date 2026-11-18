// =============================================================
// batch 109 — 微信 context_tokens 损坏覆写 + 非原子写
// ①safeReadJson 损坏返回 null → 空 map;连接层随后回写仅含新会话
//   的 map,全部老用户 contextToken 永久丢失(无法回复旧会话)。
// ②writeFileSync 非原子: 写入中崩溃可致损坏本身。
// 契约: 损坏文件保留 .corrupt 备份且保存前合并磁盘可解析部分;
//       落盘走原子写(临时文件+rename),不留半截 JSON。
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn() }))

import {
  loadWeixinPersist,
  saveWeixinContextTokens,
} from '../../../src/main/services/channels/adapters/weixin/persist'

let dir: string
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'weixin-persist-'))
})
afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true })
})

const ctxFile = () => path.join(dir, 'context_tokens.json')

describe('weixin persist — 损坏防护', () => {
  it('损坏 JSON: load 保留 .corrupt 备份不静默吞', () => {
    fs.writeFileSync(ctxFile(), '{"u1":"tok1","u2":', 'utf8')
    const state = loadWeixinPersist(dir)
    expect(state.contextByUser).toEqual({})
    expect(fs.existsSync(`${ctxFile()}.corrupt`)).toBe(true)
    expect(fs.readFileSync(`${ctxFile()}.corrupt`, 'utf8')).toBe('{"u1":"tok1","u2":')
  })

  it('保存前合并磁盘已有 token: 新会话不覆写丢老会话', async () => {
    fs.writeFileSync(ctxFile(), JSON.stringify({ old1: 'tokA', old2: 'tokB' }), 'utf8')
    // 模拟连接层加载失败后仅含新会话的内存 map
    await saveWeixinContextTokens(dir, new Map([['new1', 'tokC']]))
    const saved = JSON.parse(fs.readFileSync(ctxFile(), 'utf8')) as Record<string, string>
    expect(saved.old1).toBe('tokA')
    expect(saved.old2).toBe('tokB')
    expect(saved.new1).toBe('tokC')
  })

  it('内存值优先于磁盘旧值(同键更新生效)', async () => {
    fs.writeFileSync(ctxFile(), JSON.stringify({ u1: 'old' }), 'utf8')
    await saveWeixinContextTokens(dir, new Map([['u1', 'new']]))
    const saved = JSON.parse(fs.readFileSync(ctxFile(), 'utf8')) as Record<string, string>
    expect(saved.u1).toBe('new')
  })

  it('原子落盘: 不残留 tmp 文件且内容完整', async () => {
    await saveWeixinContextTokens(dir, new Map([['u1', 'tok1']]))
    const names = fs.readdirSync(dir)
    expect(names.filter((n) => n.includes('.tmp.'))).toEqual([])
    expect(JSON.parse(fs.readFileSync(ctxFile(), 'utf8'))).toEqual({ u1: 'tok1' })
  })

  it('正常文件 load 不产生 .corrupt(回归锚)', () => {
    fs.writeFileSync(ctxFile(), JSON.stringify({ u1: 'tok1' }), 'utf8')
    const state = loadWeixinPersist(dir)
    expect(state.contextByUser).toEqual({ u1: 'tok1' })
    expect(fs.existsSync(`${ctxFile()}.corrupt`)).toBe(false)
  })
})
