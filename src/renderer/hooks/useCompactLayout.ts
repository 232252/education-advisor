// =============================================================
// 紧凑布局 — 视口窄于 1024px（手机、平板竖屏、窄窗口）时为真
//
// 判据只看宽度，不看触屏、也不看是不是远程面：手机经远程访问拿到的是桌面的
// 同一份渲染产物，窄窗口里的浏览器、分屏的平板走的是同一条分支。
// 桌面窗口最小宽度是 1024（src/main/bootstrap/window.ts），走不到这里，
// 所以外壳与各页面的桌面写法逐字节保留（ADR 0015）。
// 断点原是 767px：768–1023 的平板竖屏落在桌面布局里，侧边栏占掉近三分之一、
// 主从两栏各剩一百多像素；现在竖屏平板也走紧凑布局（ADR 0025）。
// =============================================================

import { useSyncExternalStore } from 'react'

/**
 * 与 globals.css、ToastContainer.css 的紧凑布局媒体查询是同一条，改要一起改
 * （tests/renderer/hooks/use-compact-layout.test.tsx 钉着这几处一致）。
 * 上限 1023：再宽一像素就撞上桌面窗口的最小宽度 1024。
 */
export const COMPACT_MEDIA_QUERY = '(max-width: 1023px)'

let queryList: MediaQueryList | null = null
const listeners = new Set<() => void>()

function getQueryList(): MediaQueryList | null {
  if (queryList) return queryList
  // jsdom 等测试环境没有 matchMedia：当作桌面布局，不抛错。
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  const list = window.matchMedia(COMPACT_MEDIA_QUERY)
  const notify = (): void => {
    for (const listener of listeners) listener()
  }
  if (typeof list.addEventListener === 'function') list.addEventListener('change', notify)
  // Safari 13 及更早只有 addListener
  else list.addListener(notify)
  queryList = list
  return list
}

export function isCompactViewport(): boolean {
  return getQueryList()?.matches ?? false
}

function subscribe(listener: () => void): () => void {
  if (!getQueryList()) return () => {}
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 视口窄于 1024px 时为真；跨过断点（旋转、拖窗口）时自动更新。 */
export function useCompactLayout(): boolean {
  return useSyncExternalStore(subscribe, isCompactViewport, () => false)
}

/**
 * 给 <html> 打 data-viewport="compact" | "regular"，样式钩子与测试据此区分。
 * 启动时调用一次（main.tsx）。全局样式本身按媒体查询生效，不依赖这个标记。
 */
export function startViewportMarker(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const apply = (): void => {
    root.dataset.viewport = isCompactViewport() ? 'compact' : 'regular'
  }
  apply()
  queryList?.addEventListener('change', apply)
}
