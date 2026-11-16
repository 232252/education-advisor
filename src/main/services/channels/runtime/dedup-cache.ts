// =============================================================
// channels/runtime/dedup-cache — 已处理消息 id 去重缓存
// (M2 从 feishu-bot/dedup-cache.ts 上提,行为不变;原文件改为 re-export 壳)
// 平台至少一次投递(飞书 ack 超时/钉钉事件重推/邮件重投),重投的消息
// id 相同 — FIFO 淘汰,上限可配(飞书校准值 500)。
// =============================================================

const DEFAULT_DEDUP_CACHE_SIZE = 500

export class MessageDedupCache {
  private seenMessageIds: Set<string> = new Set()
  private seenMessageOrder: string[] = []
  private readonly capacity: number

  constructor(capacity: number = DEFAULT_DEDUP_CACHE_SIZE) {
    this.capacity = capacity > 0 ? capacity : DEFAULT_DEDUP_CACHE_SIZE
  }

  /** 该消息 id 是否已处理过 */
  has(id: string): boolean {
    return this.seenMessageIds.has(id)
  }

  /**
   * batch85: 撤销已记录的 id — 消息被丢弃(队列满)时回滚标记,
   * 平台重投同 id 时可再处理,不因「已见」被静默跳过。
   */
  forget(id: string): void {
    if (!this.seenMessageIds.delete(id)) return
    const idx = this.seenMessageOrder.indexOf(id)
    if (idx >= 0) this.seenMessageOrder.splice(idx, 1)
  }

  /** 记录已处理的消息 id(FIFO 淘汰,上限 capacity) */
  remember(id: string): void {
    // 防呆: 重复 remember 同 id 不得重复入队 — 否则 order 存双份,
    // FIFO 逐出旧份时误删 Set 中仍有效的 id(cap=1 连记两次即失忆)。
    if (this.seenMessageIds.has(id)) return
    this.seenMessageIds.add(id)
    this.seenMessageOrder.push(id)
    if (this.seenMessageOrder.length > this.capacity) {
      const oldest = this.seenMessageOrder.shift()
      if (oldest) this.seenMessageIds.delete(oldest)
    }
  }
}
