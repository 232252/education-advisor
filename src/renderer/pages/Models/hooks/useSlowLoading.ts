// =============================================================
// useSlowLoading — 「加载太久」的提示
// active 连续为 true 超过 ms 才返回 true;这一轮加载一结束就复位,下一轮从头计时
// (上一轮出过提示,重试时不能一上来就提示)。
// IPC 调用没有逐次超时:挂住了就是无限等,页面上得有一句人话和一个「重试」。
// =============================================================

import { useEffect, useState } from 'react'

/** 模型页的服务商列表:超过这个时长还在加载就提示 */
export const SLOW_LOAD_MS = 10_000

export function useSlowLoading(active: boolean, ms: number = SLOW_LOAD_MS): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setSlow(true), ms)
    return () => {
      clearTimeout(timer)
      // 这一轮加载结束了:提示从头算
      setSlow(false)
    }
  }, [active, ms])
  return slow
}
