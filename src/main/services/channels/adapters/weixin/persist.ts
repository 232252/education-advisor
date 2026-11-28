// =============================================================
// adapters/weixin/persist — cursor + context_token 落盘(可恢复长轮询/弱主动)
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import { atomicWriteSync } from '../../../../utils/atomic-write'
import { log } from '../../../../utils/logger'

/** batch190: 落盘 context_token 条目上限 —— 与 connection 的内存 LRU 同值;
 *  长期运行 + 大量不同发送者时,原实现内存与文件都无界增长。 */
export const CONTEXT_TOKEN_CAP = 512

export interface WeixinPersistState {
  cursor: string
  contextByUser: Record<string, string>
}

/** 解析落盘的 token map;非对象/损坏返回 null(与「文件不存在」区分由调用方处理) */
function parseTokenMap(text: string): Record<string, string> | null {
  try {
    const raw: unknown = JSON.parse(text)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof k === 'string' && typeof v === 'string' && v) out[k] = v
    }
    return out
  } catch {
    return null
  }
}

export function loadWeixinPersist(stateDir: string): WeixinPersistState {
  const cursorFile = path.join(stateDir, 'cursor.txt')
  const ctxFile = path.join(stateDir, 'context_tokens.json')
  let cursor = ''
  try {
    if (fs.existsSync(cursorFile)) cursor = fs.readFileSync(cursorFile, 'utf8').trim()
  } catch {
    /* ignore */
  }
  const contextByUser: Record<string, string> = {}
  try {
    if (fs.existsSync(ctxFile)) {
      const text = fs.readFileSync(ctxFile, 'utf8')
      const parsed = parseTokenMap(text)
      if (parsed) {
        Object.assign(contextByUser, parsed)
      } else {
        // batch109: 损坏文件保留 .corrupt 备份 — 原静默当空 map,随后
        // 回写仅含新会话的 map,老用户 contextToken 永久丢失且无从排查。
        try {
          fs.writeFileSync(`${ctxFile}.corrupt`, text, 'utf8')
        } catch {
          /* ignore */
        }
        log('warn', 'weixin', 'context_tokens.json 损坏,已保留 .corrupt 备份并按空表启动')
      }
    }
  } catch {
    /* ignore */
  }
  return { cursor, contextByUser }
}

export function saveWeixinCursor(stateDir: string, cursor: string): void {
  try {
    fs.mkdirSync(stateDir, { recursive: true })
    atomicWriteSync(path.join(stateDir, 'cursor.txt'), cursor ?? '')
  } catch (err) {
    log('debug', 'weixin', `save cursor failed: ${err instanceof Error ? err.message : err}`)
  }
}

export function saveWeixinContextTokens(stateDir: string, map: Map<string, string>): void {
  try {
    fs.mkdirSync(stateDir, { recursive: true })
    const ctxFile = path.join(stateDir, 'context_tokens.json')
    // batch109: 保存前合并磁盘可解析部分 — 加载期损坏/失败时内存 map
    // 可能仅含新会话,直接整体覆写会丢全部老用户 token(无法回复旧会话)。
    // 内存值优先(同键更新生效);磁盘损坏则跳过合并(load 已留 .corrupt)。
    let merged: Record<string, string> = {}
    try {
      if (fs.existsSync(ctxFile)) {
        merged = parseTokenMap(fs.readFileSync(ctxFile, 'utf8')) ?? {}
      }
    } catch {
      /* 读失败按空表,不阻断保存 */
    }
    for (const [k, v] of map) merged[k] = v
    // batch190: 合并后再封顶(内存最新写入的在对象尾部,保留末尾 CAP 条)
    const keys = Object.keys(merged)
    if (keys.length > CONTEXT_TOKEN_CAP) {
      const trimmed: Record<string, string> = {}
      for (const k of keys.slice(-CONTEXT_TOKEN_CAP)) trimmed[k] = merged[k] as string
      merged = trimmed
    }
    atomicWriteSync(ctxFile, JSON.stringify(merged, null, 0))
  } catch (err) {
    log(
      'debug',
      'weixin',
      `save context_tokens failed: ${err instanceof Error ? err.message : err}`,
    )
  }
}
