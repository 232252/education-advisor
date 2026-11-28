// =============================================================
// batch 190 — 微信 context_token 用户表无上限 + 落盘重写共用原子写
//
// 缺陷:weixinBotService.contextByUser 原是一个无上限 Map<string,string>:
// 长期运行 + 大量不同发送者时,内存 Map 与 context_tokens.json 都无界增长;
// 且每条带 contextToken 的消息都会整体重写一次该文件(写放大)。
// 另外 persist.ts 自带的 atomicWriteSync 是 utils/atomic-write 的第三份手写
// 副本(缺 fsync),batch187 已有共享实现,应复用。
//
// 契约:
//   1) 用户表是 LRU:超过 512 个用户逐出最久未用的;get 命中即刷新热度;
//   2) 落盘走共享 atomicWriteSync(内容完整,崩溃不产生半截 JSON);
//   3) 保存时仍与磁盘可解析部分合并(batch109 语义),内存值优先。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ atomicCalls: 0, reset() { mocks.atomicCalls = 0 } }))

vi.mock('electron', () => ({
  app: { getPath: () => `${fileTmpDir()}/weixin-persist-ish`, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), initLogger: vi.fn() }))
// 计数包装:仍真实落盘,用于断言走的是共享原子写
vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...actual,
    atomicWriteSync: (file: string, data: string | Buffer, opts?: unknown) => {
      mocks.atomicCalls += 1
      return actual.atomicWriteSync(file, data, opts as never)
    },
  }
})

const {
  saveWeixinContextTokens,
  saveWeixinCursor,
  loadWeixinPersist,
  CONTEXT_TOKEN_CAP,
} = await import('../../src/main/services/channels/adapters/weixin/persist')

const stateDir = path.join(
  fileTmpDir(),
  `weixin-persist-cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

beforeAll(() => {
  mkdirSync(stateDir, { recursive: true })
})
afterAll(() => {
  rmSync(stateDir, { recursive: true, force: true })
})

describe('weixin persist — 共享原子写 + 容量上限', () => {
  it('保存 context_token 走共享 atomicWriteSync,内容与磁盘合并且内存优先', () => {
    writeFileSync(
      path.join(stateDir, 'context_tokens.json'),
      JSON.stringify({ u1: 'disk-1', u2: 'disk-2' }),
      'utf8',
    )
    mocks.reset()
    saveWeixinContextTokens(
      stateDir,
      new Map([
        ['u1', 'mem-1'],
        ['u3', 'mem-3'],
      ]),
    )
    expect(mocks.atomicCalls).toBe(1)
    const saved = JSON.parse(readFileSync(path.join(stateDir, 'context_tokens.json'), 'utf8')) as Record<
      string,
      string
    >
    expect(saved).toMatchObject({ u1: 'mem-1', u2: 'disk-2', u3: 'mem-3' })
  })

  it('落盘条目数封顶(超出上限只保留最新的),文件不会无界增长', () => {
    const big: Record<string, string> = {}
    for (let i = 0; i < CONTEXT_TOKEN_CAP + 40; i++) big[`old-${i}`] = `t-${i}`
    writeFileSync(path.join(stateDir, 'context_tokens.json'), JSON.stringify(big), 'utf8')

    saveWeixinContextTokens(stateDir, new Map([['newest', 'tok']]))
    const saved = JSON.parse(readFileSync(path.join(stateDir, 'context_tokens.json'), 'utf8')) as Record<
      string,
      string
    >
    expect(Object.keys(saved).length).toBeLessThanOrEqual(CONTEXT_TOKEN_CAP)
    // 最新写入的必须保留
    expect(saved.newest).toBe('tok')
  })

  it('游标保存同样走共享原子写,load 可恢复(回归锚)', () => {
    mocks.reset()
    saveWeixinCursor(stateDir, 'cursor-xyz')
    expect(mocks.atomicCalls).toBe(1)
    expect(existsSync(path.join(stateDir, 'cursor.txt'))).toBe(true)
    expect(loadWeixinPersist(stateDir).cursor).toBe('cursor-xyz')
  })
})
