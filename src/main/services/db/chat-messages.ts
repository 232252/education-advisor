// =============================================================
// Chat 消息 / 会话 CRUD
// 从 db-service.ts DBService 对应方法拆分而来（逻辑逐字搬移,行为零变化）
// =============================================================

import type { ChatMessageInput } from '@shared/api/chat'
import { errText } from '../../utils/err-text'
import type { DbClient } from './statements'

export function saveChatMessage(ctx: DbClient, msg: ChatMessageInput): number {
  if (!ctx.ready || !ctx.stmts.insertChatMessage) return -1
  try {
    const sessionId = msg.sessionId ?? 'default'
    // batch135: 已删会话的在途 save 晚到不得重建 — 墓碑命中直接丢弃,
    // 否则 INSERT…ON CONFLICT 把会话行复活,重启后"删了又复活"。
    // 会话 id 含 Date.now()+随机后缀,复用极罕见,墓碑永久保留可接受。
    if (ctx.stmts.isSessionDeleted?.get(sessionId)) return -1
    const result = ctx.stmts.insertChatMessage.run({
      session_id: msg.sessionId ?? 'default',
      role: msg.role,
      content: msg.content,
      thinking: msg.thinking ?? null,
      // tool_calls 列存 JSON 文本。渲染层传进来的是 ToolCall[]，
      // 必须序列化后再绑定(better-sqlite3 不能直接绑数组)。
      tool_calls: msg.toolCalls?.length ? JSON.stringify(msg.toolCalls) : null,
      // batch137: 缺 timestamp 兜底 Date.now() — 原裸绑定 undefined 被
      // better-sqlite3 拒绝 catch 返回 -1 静默丢消息,而 syncSessionMeta
      // 却 ?? Date.now() 兜底,口径自相矛盾。
      timestamp: msg.timestamp ?? Date.now(),
      provider: msg.provider ?? null,
      model: msg.model ?? null,
      token_input: msg.tokenInput ?? null,
      token_output: msg.tokenOutput ?? null,
      cost: msg.cost ?? null,
    })
    // Upsert session metadata (message_count, updated_at, model)
    syncSessionMeta(ctx, msg.sessionId ?? 'default', msg.model, msg.timestamp)
    return Number(result.lastInsertRowid)
  } catch (err) {
    const errMsg = errText(err)
    ctx.setError(errMsg)
    console.error('[DB] saveChatMessage failed:', errMsg)
    return -1
  }
}

/** 同步 chat_sessions 元数据（消息计数、更新时间、模型）
 *  PERF 优化: 用增量更新 message_count = message_count + 1 替代 COUNT 查询,
 *  避免每次 saveChatMessage 都执行全表扫描 COUNT */
function syncSessionMeta(
  ctx: DbClient,
  sessionId: string,
  model?: string,
  timestamp?: number,
): void {
  if (!ctx.ready || !ctx.stmts.upsertSessionMeta) return
  try {
    const ts = timestamp ?? Date.now()
    // batch135: 会话已存在 → 仅 UPDATE 元数据 — 原无条件 upsert,
    // deleteChatSession 后在途占位 save 晚到把会话行重建("删了又复活")。
    // 不存在 → 走原 upsert INSERT 路径(首条消息/占位创建语义不变)。
    const exists = ctx.stmts.sessionExists?.get(sessionId)
    if (exists && ctx.stmts.updateSessionMeta) {
      ctx.stmts.updateSessionMeta.run(model ?? null, ts, sessionId)
      return
    }
    // 使用预编译语句,避免每次 saveChatMessage 都重新 prepare SQL
    ctx.stmts.upsertSessionMeta.run(
      sessionId,
      `对话 ${new Date().toLocaleString()}`,
      model ?? null,
      ts,
      ts,
      model ?? null,
      ts,
    )
  } catch (err) {
    console.error('[DB] syncSessionMeta failed:', err)
  }
}

/** Load chat messages for a session
 *  R2+(流畅度): 取最近 500 条(子查询倒序 LIMIT 后再正序返回) —
 *  长会话不再全量加载,超限的早期消息仍留在库里,清空会话时一并删除 */
export function loadChatMessages(
  ctx: DbClient,
  sessionId: string = 'default',
): Array<Record<string, unknown>> {
  if (!ctx.ready || !ctx.stmts.selectChatMessages) return []
  try {
    return ctx.stmts.selectChatMessages.all(sessionId) as Array<Record<string, unknown>>
  } catch (err) {
    const msg = errText(err)
    ctx.setError(msg)
    console.error('[DB] loadChatMessages failed:', msg)
    return []
  }
}

/** Rename a chat session(自动起名: 首条用户消息派生标题) */
export function renameChatSession(ctx: DbClient, sessionId: string, title: string): boolean {
  if (!ctx.ready || !ctx.db) return false
  try {
    // batch98: 查 changes — 会话已被删后自动起名 UPDATE 0 行仍返 true,
    // 渲染端按 {success:true} 更新本地标题,重启丢失(与 updateExecution 同口径)。
    const res = ctx.db
      .prepare('UPDATE chat_sessions SET title = ? WHERE id = ?')
      .run(title, sessionId)
    return res.changes > 0
  } catch (err) {
    const msg = errText(err)
    ctx.setError(msg)
    console.error('[DB] renameChatSession failed:', msg)
    return false
  }
}

/** Delete all messages for a chat session AND the session record itself
 *  修复: 两步删除用事务包裹,保证原子性(要么全删,要么全不删) */
export function deleteChatSession(ctx: DbClient, sessionId: string): boolean {
  if (!ctx.ready || !ctx.db) return false
  try {
    const delMsgs = ctx.stmts.deleteChatSession
    const delMeta = ctx.stmts.deleteChatSessionMeta
    if (!delMsgs || !delMeta) return false
    // 事务保证原子性: 消息和会话记录要么同时删除,要么同时保留
    ctx.db.transaction(() => {
      delMsgs.run(sessionId)
      delMeta.run(sessionId)
      // batch135: 登记删除墓碑,拦截在途 save 晚到重建会话行
      ctx.stmts.insertDeletedSession?.run(sessionId, Date.now())
    })()
    return true
  } catch (err) {
    const msg = errText(err)
    ctx.setError(msg)
    console.error('[DB] deleteChatSession failed:', msg)
    return false
  }
}

/** List all chat sessions ordered by updated_at DESC */
export function listChatSessions(ctx: DbClient): Array<Record<string, unknown>> {
  if (!ctx.ready || !ctx.stmts.listChatSessions) return []
  try {
    return ctx.stmts.listChatSessions.all() as Array<Record<string, unknown>>
  } catch (err) {
    const msg = errText(err)
    ctx.setError(msg)
    console.error('[DB] listChatSessions failed:', msg)
    return []
  }
}
