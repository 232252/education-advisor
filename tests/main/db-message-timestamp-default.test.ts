// batch 137 — saveChatMessage 缺 timestamp 静默丢消息
// insert 绑定 timestamp: msg.timestamp(better-sqlite3 拒绝 undefined →
// catch 返回 -1 消息丢失),而同函数 syncSessionMeta 却 timestamp ?? Date.now()
// 兜底 — 口径自相矛盾。WebUI 网关复用同一 IPC 面,畸形/旧客户端载荷可触发。

import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  listChatSessions,
  loadChatMessages,
  saveChatMessage,
} from '../../src/main/services/db/chat-messages'
import { createTables } from '../../src/main/services/db/schema'
import { prepareAllStatements, type DbClient } from '../../src/main/services/db/statements'

describe('saveChatMessage — timestamp 兜底', () => {
  let db: InstanceType<typeof Database>
  let ctx: DbClient

  beforeAll(() => {
    db = new Database(':memory:')
    createTables(db)
    ctx = {
      ready: true,
      db,
      stmts: prepareAllStatements(db),
      setError: () => {},
    }
  })

  afterAll(() => {
    db.close()
  })

  it('缺 timestamp 返回行 id 而非 -1(缺陷形态: 静默丢消息)', () => {
    const id = saveChatMessage(ctx, { sessionId: 's-ts', role: 'user', content: '无时间戳' } as never)
    expect(id).toBeGreaterThan(0)
    const messages = loadChatMessages(ctx, 's-ts')
    expect(messages.some((m) => m.content === '无时间戳')).toBe(true)
  })

  it('缺 timestamp 时会话元数据仍同步(口径一致)', () => {
    saveChatMessage(ctx, { sessionId: 's-ts-meta', role: 'user', content: 'x' } as never)
    expect(listChatSessions(ctx).some((s) => s.id === 's-ts-meta')).toBe(true)
  })

  it('显式 timestamp 照常(回归锚)', () => {
    const id = saveChatMessage(ctx, {
      sessionId: 's-ts-explicit',
      role: 'user',
      content: '有时间戳',
      timestamp: 12345,
    })
    expect(id).toBeGreaterThan(0)
    const messages = loadChatMessages(ctx, 's-ts-explicit')
    expect(messages[0]?.timestamp).toBe(12345)
  })
})