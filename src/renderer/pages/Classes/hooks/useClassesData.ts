// =============================================================
// 班级数据加载 hook — 班级列表 + 学生数统计（EAA 异步不阻塞）
//
// M20: 班级/学生数据改走共享 store(stores/class + stores/student):
//   - classes ← classStore(建班/存档/删除后 loadClasses force 刷新)
//   - allStudents/counts ← studentStore 原始全量(含 Deleted,与原行为一致)
// 学生加载不阻塞班级列表显示(loading 仅跟踪班级,与原实现一致)。
// 原 mountedRef 卸载保护不再需要 — 写入的是 store 而非组件 state。
// 本 hook 对外 API 不变 — ClassesPage 零改动。
// =============================================================

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useT } from '../../../i18n'
import { useClassStore } from '../../../stores/class/store'
import { useStudentStore } from '../../../stores/student/store'
import { toast } from '../../../stores/toastStore'

/** 学生数统计：class_id → 人数 */
export type ClassCountMap = Record<string, number>

/** 加载班级列表与学生数统计（学生数随共享 store 数据到达自动更新） */
export function useClassesData() {
  const { t } = useT()
  const classes = useClassStore((s) => s.items)
  const classesLoading = useClassStore((s) => s.loading)
  const classesSettled = useClassStore((s) => s.settled)
  const classesError = useClassStore((s) => s.error)
  const classesLoadedAt = useClassStore((s) => s.lastFetchedAt)
  // 原始全量学生(含 Deleted) — 人数统计口径与原实现一致
  const allStudents = useStudentStore((s) => s.items)

  // 班级加载异常提示(与原行为一致: 仅 IPC 异常 toast)
  const lastErrorRef = useRef<string | null>(null)
  useEffect(() => {
    if (classesError && classesError !== lastErrorRef.current) {
      toast.error(t('toast.students.loadClassFailed'))
    }
    lastErrorRef.current = classesError
  }, [classesError, t])

  // 页面重载(挂载/班级变更后): 班级与学生都 force 刷新 —
  // 转班/调班后 3s TTL 内的非强制学生会命中旧缓存,人数统计失真。
  // 学生加载仍不阻塞班级列表显示(loading 仅跟踪班级);
  // 跨页挂载去重由 store 的 _pending/TTL 语义承担,不靠这里的非强制。
  const loadClasses = useCallback(async () => {
    await Promise.all([
      useClassStore.getState().fetchItems({ force: true }),
      useStudentStore.getState().fetchItems({ force: true }),
    ])
  }, [])

  useEffect(() => {
    loadClasses()
  }, [loadClasses])

  // 学生数统计: class_id → 人数(store 数据到达后自动重算)
  // batch101: 排除软删除 — 原含 Deleted 致人数虚高,删班守卫被已删学生
  // 永久阻止(班里实际已无在读学生);与名单/其余页面口径一致。
  const counts = useMemo(() => {
    const map: ClassCountMap = {}
    for (const s of allStudents) {
      if (s.class_id && s.status !== 'Deleted') map[s.class_id] = (map[s.class_id] ?? 0) + 1
    }
    return map
  }, [allStudents])

  const loading = classesLoading || !classesSettled
  // 班级列表成功拿到过(batch262):class_id 跳转在拿到之前不消费参数 ——
  // 拉取失败(IPC 抛错 / 失败信封)后那份空列表不算「没有这个班」
  const ready = classesLoadedAt > 0

  return { classes, allStudents, counts, loading, ready, loadClasses }
}
