// =============================================================
// Class Store — 班级列表共享数据层 (M20)
// class.list 走本地 SQLite(极快),共享的主要收益不是省 spawn,
// 而是"一处写(建班/存档/删除)全局刷新"与状态单一来源。
// TTL/并发去重/generation 语义见 lib/create-shared-list-store。
// =============================================================

import type { ClassEntity } from '@shared/types'
import { getAPI } from '../../lib/ipc-client'
import { createSharedListStore, resetSharedListStore } from '../lib/create-shared-list-store'

export const useClassStore = createSharedListStore<ClassEntity>(async () => {
  const r = await getAPI().class.list()
  return { success: r.success, data: r.data }
})

/** 测试辅助: 重置为初始状态(vitest 单文件多用例间隔离用) */
export const resetClassStoreForTest = (): void => resetSharedListStore(useClassStore)

/**
 * 班级写操作(建班/改班/存档/恢复/删除)成功后调用:
 * 重置 TTL 时间戳,使下一处非强制 fetch(如学生页的班级下拉)绕过 3s 缓存
 * 强制重拉。否则建班后立刻去学生页添加学生,下拉仍是旧缓存(空),
 * 提示"请先创建班级"(CDP 实测复现的缺陷)。
 */
export const invalidateClassCache = (): void => {
  // 防呆: 与学生侧同型 — 递增 generation 作废旧在途响应,清 _pending
  // 迫使下次非强制 fetch 发新请求,避免复用写前旧数据。
  const s = useClassStore.getState()
  useClassStore.setState({ lastFetchedAt: 0, _pending: null, _generation: s._generation + 1 })
}
