// =============================================================
// batch 78 — 清理过期消息须回写 chat_sessions.message_count
// 缺陷: cleanupOldData 删 90 天前消息后不回写计数,计数只在插入时 +1。
// 会话列表 messageCount 显示幽灵条数,消息全删的会话仍显示旧计数。
// 契约: 清理收尾对受影响 session 用 COUNT 重算 message_count。
// =============================================================

import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { cleanupOldData } from '../../src/main/services/db/maintenance'
import { createTables } from '../../src/main/services/db/schema'
import type { DbClient } from '../../src/main/services/db/statements'

function makeCtx(db: Database): DbClient {
  return { ready: true, db, stmts: {}, setError: () => {} }
}

function seedSession(db: Database, id: string, count: number): void {
  db.prepare(
    'INSERT INTO chat_sessions (id, title, created_at, updated_at, message_count) VALUES (?, ?, ?, ?, ?)',
  ).run(id, '会话', Date.now(), Date.now(), count)
}

function seedMessage(db: Database, sessionId: string, timestamp: number): void {
  db.prepare(
    'INSERT INTO chat_messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)',
  ).run(sessionId, 'user', '内容', timestamp)
}

describe('cleanupOldData — 会话计数回写', () => {
  it('删过期消息后 message_count 与实际行数一致', async () => {
    const db = new Database(':memory:')
    createTables(db)
    const now = Date.now()
    const old = now - 100 * 24 * 60 * 60 * 1000 // 100 天前(超 90 天)
    seedSession(db, 's1', 5)
    // 3 条过期 + 2 条新
    seedMessage(db, 's1', old)
    seedMessage(db, 's1', old + 1)
    seedMessage(db, 's1', old + 2)
    seedMessage(db, 's1', now)
    seedMessage(db, 's1', now + 1)

    const r = await cleanupOldData(makeCtx(db), 90, 1000, 10)
    expect(r.messages).toBe(3)
    const row = db.prepare('SELECT message_count FROM chat_sessions WHERE id = ?').get('s1') as {
      message_count: number
    }
    const actual = (
      db.prepare('SELECT COUNT(*) as c FROM chat_messages WHERE session_id = ?').get('s1') as { c: number }
    ).c
    expect(row.message_count).toBe(actual)
    expect(row.message_count).toBe(2)
    db.close()
  })

  it('消息全删的会话计数归零', async () => {
    const db = new Database(':memory:')
    createTables(db)
    const old = Date.now() - 100 * 24 * 60 * 60 * 1000
    seedSession(db, 's2', 3)
    seedMessage(db, 's2', old)
    seedMessage(db, 's2', old + 1)
    seedMessage(db, 's2', old + 2)

    await cleanupOldData(makeCtx(db), 90, 1000, 10)
    const row = db.prepare('SELECT message_count FROM chat_sessions WHERE id = ?').get('s2') as {
      message_count: number
    }
    expect(row.message_count).toBe(0)
    db.close()
  })

  it('无过期消息时计数不变(回归锚)', async () => {
    const db = new Database(':memory:')
    createTables(db)
    const now = Date.now()
    seedSession(db, 's3', 2)
    seedMessage(db, 's3', now)
    seedMessage(db, 's3', now + 1)

    const r = await cleanupOldData(makeCtx(db), 90, 1000, 10)
    expect(r.messages).toBe(0)
    const row = db.prepare('SELECT message_count FROM chat_sessions WHERE id = ?').get('s3') as {
      message_count: number
    }
    expect(row.message_count).toBe(2)
    db.close()
  })
})