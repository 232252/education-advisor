// =============================================================
// useInterval — 间隔执行 hook(自动清理,无需手动 clearInterval)
// 用法: useInterval(() => fetch(), 5000) — 每 5 秒执行一次
// =============================================================

import { useEffect, useRef } from 'react'

export function useInterval(callback: () => void, delayMs: number | null): void {
  const savedCallback = useRef<() => void>(callback)

  // 保持最新 callback
  useEffect(() => {
    savedCallback.current = callback
  }, [callback])

  useEffect(() => {
    // batch131: NaN/0/Infinity 一律暂停 — 原仅 null||<0 早退,NaN<0 为 false,
    // setInterval(fn,NaN/0) 按最小间隔触发,CPU 空转请求风暴。
    if (delayMs === null || !Number.isFinite(delayMs) || delayMs <= 0) return
    const id = setInterval(() => savedCallback.current(), delayMs)
    return () => clearInterval(id)
  }, [delayMs])
}
