// =============================================================
// SplitPane — 左右可拖动分栏(桌面鼠标拖拽,零依赖)
// 分隔条 mousedown 起拖 → window mousemove 改左栏占比 → mouseup 落定;
// 占比持久化到 localStorage(storageKey 必填,多实例互不串位),
// 双击分隔条恢复默认占比。拖拽期间全局禁用文本选择/统一列宽光标。
// =============================================================

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useCompactLayout } from '../hooks/useCompactLayout'
import { useT } from '../i18n'
import { cn } from '../lib/ui-utils'

interface SplitPaneProps {
  storageKey: string
  /** 左栏默认占比(0-1) */
  defaultRatio: number
  /** 占比钳制范围(0-1) */
  minRatio?: number
  maxRatio?: number
  className?: string
  /**
   * 左栏不显示 (紧凑布局下选了详情就整屏看详情)。左右两栏与分隔条都还在, 只是左栏与分隔条藏起来 ——
   * 右栏在两种布局下是同一个元素、在同一个位置上, 跨过断点 (平板转屏) 时它里面的东西不重挂载 (ADR 0025)。
   */
  hideLeft?: boolean
  /** 恰好两栏: [左, 右] */
  children: [ReactNode, ReactNode]
}

function clampRatio(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min
  return Math.min(max, Math.max(min, v))
}

// batch91: 恢复值钳到调用方 min/max(原硬编码 0.05-0.95 忽略 props,
// 存储值可越出调用方声明的范围)
function loadRatio(storageKey: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === null) return clampRatio(fallback, min, max)
    return clampRatio(Number.parseFloat(raw), min, max)
  } catch {
    return clampRatio(fallback, min, max)
  }
}

/** 键盘微调步长(2%) */
const KEY_STEP = 0.02

export function SplitPane({
  storageKey,
  defaultRatio,
  minRatio = 0.2,
  maxRatio = 0.8,
  className,
  hideLeft = false,
  children,
}: SplitPaneProps) {
  const { t } = useT()
  const compact = useCompactLayout()
  const [ratio, setRatio] = useState(() => loadRatio(storageKey, defaultRatio, minRatio, maxRatio))
  const [dragging, setDragging] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const stopDrag = useCallback(() => setDragging(false), [])

  // 拖拽监听挂 window:鼠标移出分隔条甚至窗口仍可继续拖
  useEffect(() => {
    if (!dragging) return
    const onMove = (e: MouseEvent) => {
      const el = containerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      setRatio(clampRatio((e.clientX - rect.left) / rect.width, minRatio, maxRatio))
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopDrag()
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', stopDrag)
    window.addEventListener('keydown', onKey)
    // 拖拽期间禁文本选择 + 全窗口列宽光标,避免划选/光标闪烁
    const prevSelect = document.body.style.userSelect
    const prevCursor = document.body.style.cursor
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', stopDrag)
      window.removeEventListener('keydown', onKey)
      document.body.style.userSelect = prevSelect
      document.body.style.cursor = prevCursor
    }
  }, [dragging, minRatio, maxRatio, stopDrag])

  // 落定时才写 localStorage(拖拽高频写盘无意义)
  useEffect(() => {
    if (dragging) return
    try {
      window.localStorage.setItem(storageKey, String(ratio))
    } catch {
      // 隐私模式等写入失败可忽略
    }
  }, [dragging, ratio, storageKey])

  // 紧凑布局（窄于 1024px）：左右分栏放不下，也拖不动——改成上下堆叠、整页滚动。
  // 左栏本来就藏着 (hideLeft) 的不堆叠: 走下面的结构, 右栏才与桌面布局是同一个元素
  if (compact && !hideLeft) {
    return (
      <div
        ref={containerRef}
        data-testid="split-pane-stacked"
        className={cn('flex min-w-0 flex-col overflow-y-auto overscroll-contain', className)}
      >
        <div className="min-w-0 shrink-0">{children[0]}</div>
        <div className="h-1.5 w-full shrink-0 bg-gray-200 dark:bg-white/[0.08]" />
        <div className="min-w-0 shrink-0">{children[1]}</div>
      </div>
    )
  }

  return (
    <div ref={containerRef} className={cn('flex min-w-0 overflow-hidden', className)}>
      <div
        className={cn('min-w-0 shrink-0 overflow-hidden', hideLeft && 'hidden')}
        style={hideLeft ? undefined : { width: `${ratio * 100}%` }}
      >
        {children[0]}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={Math.round(minRatio * 100)}
        aria-valuemax={Math.round(maxRatio * 100)}
        tabIndex={hideLeft ? -1 : 0}
        onMouseDown={(e) => {
          // 左键起拖;双击复位由 onDoubleClick 处理
          if (e.button === 0) setDragging(true)
        }}
        onKeyDown={(e) => {
          // batch91: role=separator + tabIndex=0 必须兑现键盘操作
          // (方向键 2% 步进,Home/End 到边界;钳到调用方 min/max)
          let next: number | null = null
          if (e.key === 'ArrowLeft') next = ratio - KEY_STEP
          else if (e.key === 'ArrowRight') next = ratio + KEY_STEP
          else if (e.key === 'Home') next = minRatio
          else if (e.key === 'End') next = maxRatio
          if (next === null) return
          e.preventDefault()
          setRatio(clampRatio(next, minRatio, maxRatio))
        }}
        onDoubleClick={() => setRatio(clampRatio(defaultRatio, minRatio, maxRatio))}
        className={cn(
          'w-1.5 shrink-0 cursor-col-resize bg-gray-200 transition-colors hover:bg-blue-300 dark:bg-white/[0.08] dark:hover:bg-blue-500/50',
          hideLeft && 'hidden',
          dragging && 'bg-blue-400 dark:bg-blue-500',
        )}
        title={t('common.splitPane.hint', '拖动或方向键调整分栏宽度 · 双击复位')}
      />
      <div className="min-w-0 flex-1 overflow-hidden">{children[1]}</div>
    </div>
  )
}
