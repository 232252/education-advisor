// batch 135 — 删除会话与在途 saveMessage 竞态复活(DB 层)
// saveChatMessage 无条件 syncSessionMeta upsert(INSERT…ON CONFLICT)。
// createSession 占位落库 fire-and-forget;先 deleteChatSession 后占位 save
// 到达 → 会话行被重建,重启后"删了又复活"。
// 契约: 元数据同步仅当会话存在才 UPDATE,占位创建走显式 insert。

import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  deleteChatSession,
  listChatSessions,
  saveChatMessage,
} from '../../src/main/services/db/chat-messages'
import { createTables } from '../../src/main/services/db/schema'
import { prepareAllStatements, type DbClient } from '../../src/main/services/db/statements'

describe('DB — 删除会话后 save 不复活', () => {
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

  it('先删后占位 save 不得重建会话行(缺陷形态: upsert 复活)', () => {
    // 正常创建: 占位 save 建立会话行
    saveChatMessage(ctx, { sessionId: 's-del', role: 'system', content: '', timestamp: 1 })
    expect(listChatSessions(ctx).some((s) => s.id === 's-del')).toBe(true)
    // 删除会话
    expect(deleteChatSession(ctx, 's-del')).toBe(true)
    expect(listChatSessions(ctx).some((s) => s.id === 's-del')).toBe(false)
    // 在途占位 save 晚到 — 不得重建会话行
    saveChatMessage(ctx, { sessionId: 's-del', role: 'system', content: '', timestamp: 2 })
    expect(listChatSessions(ctx).some((s) => s.id === 's-del')).toBe(false)
  })

  it('正常会话 save 仍增量更新元数据(回归锚)', () => {
    saveChatMessage(ctx, { sessionId: 's-live', role: 'system', content: '', timestamp: 1 })
    saveChatMessage(ctx, { sessionId: 's-live', role: 'user', content: '你好', timestamp: 2, model: 'm1' })
    const sessions = listChatSessions(ctx)
    const live = sessions.find((s) => s.id === 's-live')
    expect(live).toBeDefined()
    expect(live?.message_count).toBe(2)
    expect(live?.model).toBe('m1')
  })

  it('首条消息仍可创建会话(回归锚)', () => {
    saveChatMessage(ctx, { sessionId: 's-new', role: 'user', content: '首条', timestamp: 1 })
    expect(listChatSessions(ctx).some((s) => s.id === 's-new')).toBe(true)
  })
})