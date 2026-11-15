// =============================================================
// Student Store — EAA 学生列表共享数据层 (M20)
// 之前四页各自 fetch eaa.listStudents 各存一份: 页面切换重复
// spawn EAA 二进制(~95ms/次),且一处写后另一处不刷新。收敛为
// 单一 store,Students/Classes/Dashboard/Academics 全部复用。
// TTL/并发去重/generation 语义见 lib/create-shared-list-store。
// store 存未过滤全量(含 Deleted),消费方按需过滤。
// =============================================================

import type { EAAStudent } from '@shared/types'
import { getAPI } from '../../lib/ipc-client'
import { createSharedListStore, resetSharedListStore } from '../lib/create-shared-list-store'

export const useStudentStore = createSharedListStore<EAAStudent>(async () => {
  const r = await getAPI().eaa.listStudents()
  return { success: r.success && !!r.data?.students, data: r.data?.students ?? null }
})

/** 强制刷新: 先清 EAA 主进程读缓存,再 force 拉取 */
export async function refreshStudents(): Promise<EAAStudent[]> {
  try {
    await getAPI().eaa.invalidateCache()
  } catch {
    /* 清缓存失败不阻塞刷新 */
  }
  return useStudentStore.getState().fetchItems({ force: true })
}

/**
 * 学生写操作(转班/调班/向导批量添加)成功后调用:
 * 重置 TTL 时间戳,使下一处非强制 fetch(如班级页人数统计)绕过 3s 缓存
 * 强制重拉。否则转班后立刻看班级详情,名单/人数仍是旧归属
 * (与班级侧 invalidateClassCache 同型,见 class/store.ts)。
 */
export const invalidateStudentCache = (): void => {
  // 防呆: 只清 TTL 不清 _pending 时,写后失效若初始 fetch 仍在途,
  // 下一处非强制 fetch 会复用写前旧请求 → 旧归属再"新鲜"3s。
  // 递增 generation 使旧在途响应作废,清 _pending 迫使下次发新请求。
  const s = useStudentStore.getState()
  useStudentStore.setState({ lastFetchedAt: 0, _pending: null, _generation: s._generation + 1 })
}

/** 测试辅助: 重置为初始状态(vitest 单文件多用例间隔离用) */
export const resetStudentStoreForTest = (): void => resetSharedListStore(useStudentStore)
