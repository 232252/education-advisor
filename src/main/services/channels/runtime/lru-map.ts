// =============================================================
// runtime/lru-map — 带「访问刷新热度」的有上限 Map(真 LRU)
// =============================================================
// 各渠道引擎里已有 6 处手写同一段逻辑(命中 delete+set 刷新、超上限逐出最久
// 未用)。新增缓存(微信 typing ticket、小艺会话表)统一用本实现,不再各写一份
// —— 无上限 Map 在长期运行 + 大量不同发送者时内存与落盘都只增不减(batch190)。

export class LruMap<V> {
  private readonly map = new Map<string, V>()
  readonly max: number

  constructor(max: number) {
    // 防呆: NaN/Infinity/<=0 会让上限失效(逐出循环永不触发或立即清空)
    if (!Number.isFinite(max) || max <= 0 || !Number.isInteger(max)) {
      throw new Error(`LruMap max 必须是有限正整数,收到 ${String(max)}`)
    }
    this.max = max
  }

  get size(): number {
    return this.map.size
  }

  keys(): IterableIterator<string> {
    return this.map.keys()
  }

  entries(): IterableIterator<[string, V]> {
    return this.map.entries()
  }

  /** 是否存在(不刷新热度) */
  has(key: string): boolean {
    return this.map.has(key)
  }

  /** 读取并刷新热度:命中的键移到「最久未用」队尾 */
  get(key: string): V | undefined {
    const value = this.map.get(key)
    if (value === undefined) return undefined
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }

  /** 写入并置为最新;超上限时逐出最久未用的键 */
  set(key: string, value: V): this {
    // Map.set 对已存在的键不改插入序,须先删再插才是真 LRU
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, value)
    this.evict()
    return this
  }

  delete(key: string): boolean {
    return this.map.delete(key)
  }

  clear(): void {
    this.map.clear()
  }

  /** 逐出超额部分,返回被逐出的键(按被逐出顺序) */
  evict(): string[] {
    const evicted: string[] = []
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
      evicted.push(oldest)
    }
    return evicted
  }
}
