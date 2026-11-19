// =============================================================
// useDebouncedCallback — 回调防抖 hook
// 与 useDebounce 并存：useDebounce 防抖的是"值"，本 hook 防抖的是"回调调用"。
// 自动管理 timer 生命周期（卸载/re-render/fn 变化时清理），替换页面里
// 手写的 useRef<NodeJS.Timeout|null> + useEffect(cleanup) 样板。
// =============================================================

import { useCallback, useEffect, useRef } from 'react'

export function useDebouncedCallback<TArgs extends unknown[]>(
  fn: (...args: TArgs) => void,
  ms: number,
): (...args: TArgs) => void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 用 ref 持有最新 fn，避免 timer 触发时调用过期闭包
  const fnRef = useRef(fn)
  fnRef.current = fn

  // batch121: 依赖 [ms] — 原 [] 仅卸载清理,ms 100→1000 后旧 timer 仍按
  // 100ms 触发,与文件头「re-render 变化时清理」契约漂移。
  // biome-ignore lint/correctness/useExhaustiveDependencies: ms 变化须重跑 cleanup 清在途 timer,刻意依赖
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [ms])

  return useCallback(
    (...args: TArgs) => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      // batch133: 非法 ms 回退默认窗口 — NaN/0/负数裸传 setTimeout 按最小
      // 间隔触发,防抖完全失效(useAutoDismiss/useInterval 同口径)。
      const usedMs = Number.isFinite(ms) && ms > 0 ? ms : 300
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        fnRef.current(...args)
      }, usedMs)
    },
    [ms],
  )
}
