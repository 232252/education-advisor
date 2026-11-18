// =============================================================
// batch 98 — renameChatSession 不查 changes: 不存在的 sessionId
// UPDATE 0 行仍返回 true → IPC {success:true} → 渲染端按成功更新
// 本地标题(chat-autoname-envelope 锁定该信任契约),会话已被删后
// 自动起名假成功,重启标题丢失。
// 契约: 0 行命中返回 false;真实改名返回 true(与 updateExecution
// 的 changes 检查同口径)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import type { DbClient } from '../../src/main/services/db/statements'
import { renameChatSession } from '../../src/main/services/db/chat-messages'

function makeCtx(changes: number): DbClient {
  return {
    ready: true,
    db: {
      prepare: vi.fn(() => ({ run: vi.fn(() => ({ changes })) })),
      transaction: vi.fn((fn: () => void) => fn),
    },
    stmts: {},
    setError: vi.fn(),
  } as unknown as DbClient
}

describe('renameChatSession — changes 检查', () => {
  it('不存在的会话(0 行)返回 false,不得假成功', () => {
    expect(renameChatSession(makeCtx(0), 'ghost', '新标题')).toBe(false)
  })

  it('真实改名(1 行)返回 true(回归锚)', () => {
    expect(renameChatSession(makeCtx(1), 's1', '新标题')).toBe(true)
  })

  it('未就绪返回 false(回归锚)', () => {
    const ctx = makeCtx(1)
    ;(ctx as unknown as { ready: boolean }).ready = false
    expect(renameChatSession(ctx, 's1', '新标题')).toBe(false)
  })
})
