// =============================================================
// updateExecution — undefined 字段不得覆盖已有值
//
// 缺陷: 注释承诺"字段为 undefined 时不覆盖",实现 ?? null 把
// 二次部分更新的 output/tokens 清空。契约: COALESCE 保留旧值。
// 用真实 better-sqlite3 内存库验证(不 mock SQL 语义)。
// =============================================================

import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { updateExecution } from '../../src/main/services/db/agent-executions'
import { createTables } from '../../src/main/services/db/schema'
import { prepareAllStatements } from '../../src/main/services/db/statements'

function makeCtx() {
  const db = new Database(':memory:')
  createTables(db)
  const stmts = prepareAllStatements(db)
  return {
    db,
    ctx: {
      ready: true,
      stmts,
      setError: vi.fn(),
    } as never,
  }
}

describe('updateExecution — 部分更新保留旧值', () => {
  it('二次更新只传 status:output/tokens 不被清空', () => {
    const { db, ctx } = makeCtx()
    db.prepare(
      'INSERT INTO agent_executions (agent_id, started_at, status) VALUES (?, ?, ?)',
    ).run('a1', 1, 'running')
    const id = Number(db.prepare('SELECT last_insert_rowid() as id').get().id)

    expect(
      updateExecution(ctx, id, {
        status: 'success',
        output: '完整输出',
        tokensInput: 100,
        tokensOutput: 50,
        costTotal: 0.02,
      }),
    ).toBe(true)
    // 第二次部分更新(如中止收尾只改状态)
    expect(updateExecution(ctx, id, { status: 'aborted' })).toBe(true)

    const row = db.prepare('SELECT * FROM agent_executions WHERE id = ?').get(id) as {
      status: string
      output: string
      tokens_input: number
      tokens_output: number
      cost_total: number
    }
    expect(row.status).toBe('aborted')
    expect(row.output).toBe('完整输出')
    expect(row.tokens_input).toBe(100)
    expect(row.tokens_output).toBe(50)
    expect(row.cost_total).toBe(0.02)
    db.close()
  })

  it('显式传值仍可覆盖(含空串 error)', () => {
    const { db, ctx } = makeCtx()
    db.prepare(
      'INSERT INTO agent_executions (agent_id, started_at, status) VALUES (?, ?, ?)',
    ).run('a1', 1, 'running')
    const id = Number(db.prepare('SELECT last_insert_rowid() as id').get().id)
    updateExecution(ctx, id, { status: 'success', output: 'v1' })
    updateExecution(ctx, id, { status: 'failure', output: 'v2', error: 'boom' })
    const row = db.prepare('SELECT * FROM agent_executions WHERE id = ?').get(id) as {
      output: string
      error: string
    }
    expect(row.output).toBe('v2')
    expect(row.error).toBe('boom')
    db.close()
  })
})