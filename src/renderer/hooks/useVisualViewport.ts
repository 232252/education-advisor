// =============================================================
// useVisualViewport — 软键盘弹出时按「可视视口」收缩根高度
//
// iOS 与新版 Android Chrome 弹出软键盘时只收缩可视视口，100vh / 100dvh 都不变，
// 贴在底部的输入框会被键盘盖住。这里把 visualViewport 的位置与高度写成 CSS 变量，
// 紧凑布局的外壳据此定位。只在紧凑布局的外壳里挂；桌面没有影响。
// =============================================================

import { useEffect } from 'react'

export function useVisualViewport(): void {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    const apply = (): void => {
      root.style.setProperty('--ea-vv-top', `${Math.round(viewport.offsetTop)}px`)
      root.style.setProperty('--ea-vv-height', `${Math.round(viewport.height)}px`)
    }
    apply()
    viewport.addEventListener('resize', apply)
    viewport.addEventListener('scroll', apply)
    return () => {
      viewport.removeEventListener('resize', apply)
      viewport.removeEventListener('scroll', apply)
      root.style.removeProperty('--ea-vv-top')
      root.style.removeProperty('--ea-vv-height')
    }
  }, [])
}
