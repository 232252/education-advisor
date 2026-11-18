// =============================================================
// channels/runtime/recent-files — 每会话"最近发来的文件"记忆
// (M2 从 feishu-bot/recent-files.ts 上提,行为不变;原文件改为 re-export 壳)
// 用户常先发文件、随后只说"这个你看得到吗/把刚才的表录入"。
// 把最近文件路径注入 Agent prompt,Agent 即可按路径读取。
// 平台无关(按 chatId 记忆,与渠道无关)。
// =============================================================

export interface RecentFile {
  name: string
  path: string
  /** 记录时间(ms 时间戳) */
  at: number
}

/** 记忆参数(默认值 = 阶段 0 飞书校准值) */
export interface RecentFilesOptions {
  /** 每会话保留的最近文件数 */
  perChat?: number
  /** 文件引用有效期(ms) */
  ttlMs?: number
  /** 同时记忆的会话数上限(防长期运行内存无界增长) */
  maxChats?: number
}

const DEFAULT_PER_CHAT = 5
const DEFAULT_TTL_MS = 30 * 60 * 1000
const DEFAULT_MAX_CHATS = 512

export class RecentFilesStore {
  private byChat = new Map<string, RecentFile[]>()
  private readonly perChat: number
  private readonly ttlMs: number
  private readonly maxChats: number

  constructor(options: RecentFilesOptions = {}) {
    // batch119: 与 maxChats 对称的有限正数校验 — perChat:-1 时 slice(0,-1)
    // 每次 note 净增一条无界增长;ttlMs:NaN 时 fresh 恒 false 记忆全失效
    // 且 prune 永不清过期。
    this.perChat =
      Number.isFinite(options.perChat) && (options.perChat as number) >= 1
        ? Math.floor(options.perChat as number)
        : DEFAULT_PER_CHAT
    this.ttlMs =
      Number.isFinite(options.ttlMs) && (options.ttlMs as number) > 0
        ? (options.ttlMs as number)
        : DEFAULT_TTL_MS
    this.maxChats =
      Number.isFinite(options.maxChats) && (options.maxChats as number) >= 1
        ? Math.floor(options.maxChats as number)
        : DEFAULT_MAX_CHATS
  }

  /** 当前记忆的会话数(观测/测试用) */
  chatCount(): number {
    return this.byChat.size
  }

  /** 记录一个文件(去重按 path,最新在前,截断到上限) */
  note(chatId: string, file: { name: string; path: string }, at = Date.now()): void {
    const list = this.byChat.get(chatId) ?? []
    const filtered = list.filter((f) => f.path !== file.path)
    filtered.unshift({ name: file.name, path: file.path, at })
    // batch58: Map.set 对已有键不改插入序 — 先删再插才真正刷新 LRU 位置,
    // 否则活跃会话被 prune 当"最旧"逐出(注释承诺的"重插会刷新"未兑现)。
    this.byChat.delete(chatId)
    this.byChat.set(chatId, filtered.slice(0, this.perChat))
    this.prune(at)
  }

  /** 该会话在有效期内的最近文件(最新在前) */
  fresh(chatId: string, now = Date.now()): RecentFile[] {
    const list = this.byChat.get(chatId) ?? []
    return list.filter((f) => now - f.at <= this.ttlMs)
  }

  /**
   * 增长防护(仅 note 时机会式执行,不引入定时器):
   * ①清理全员过期的会话条目;②仍超上限时按最旧记录逐出
   * (Map 迭代序 = 插入序,重插会刷新,近似 LRU)。
   */
  private prune(now: number): void {
    for (const [id, list] of this.byChat) {
      if (list.every((f) => now - f.at > this.ttlMs)) this.byChat.delete(id)
    }
    while (this.byChat.size > this.maxChats) {
      const oldest = this.byChat.keys().next().value
      if (oldest === undefined) break
      this.byChat.delete(oldest)
    }
  }
}
