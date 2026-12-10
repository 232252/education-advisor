// =============================================================
// useCompactLayout — 紧凑布局的判据 (ADR 0015, 平板竖屏的修订见 ADR 0025)
// 覆盖: 没有 matchMedia 的环境按桌面处理、窄于 1024px (含平板竖屏) 为真、
//       样式里的媒体查询与判据是同一个断点、
//       跨过断点 (旋转、拖窗口) 时订阅者自动更新、退订后不再通知
// =============================================================

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeList {
  matches: boolean
  addEventListener: (type: string, fn: () => void) => void
  removeEventListener: (type: string, fn: () => void) => void
}

function installMatchMedia(initial: boolean): {
  queries: string[]
  set: (matches: boolean) => void
} {
  const listeners = new Set<() => void>()
  const list: FakeList = {
    matches: initial,
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
  }
  const queries: string[] = []
  vi.stubGlobal('matchMedia', (query: string) => {
    queries.push(query)
    return list
  })
  return {
    queries,
    set: (matches) => {
      list.matches = matches
      for (const fn of listeners) fn()
    },
  }
}

/** 模块把 MediaQueryList 缓存在模块级: 每个用例重新加载一份 */
async function loadModule() {
  vi.resetModules()
  return import('../../../src/renderer/hooks/useCompactLayout')
}

describe('useCompactLayout', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('没有 matchMedia (jsdom、旧内核) 时按桌面布局, 不抛错', async () => {
    const mod = await loadModule()
    expect(mod.isCompactViewport()).toBe(false)
    const { result } = renderHook(() => mod.useCompactLayout())
    expect(result.current).toBe(false)
  })

  it('视口窄于 1024px 为真 (手机与平板竖屏都走紧凑布局); 钩子只发这一条查询', async () => {
    const media = installMatchMedia(true)
    const mod = await loadModule()
    const { result } = renderHook(() => mod.useCompactLayout())
    expect(result.current).toBe(true)
    expect(media.queries).toEqual(['(max-width: 1023px)'])
    expect(mod.COMPACT_MEDIA_QUERY).toBe('(max-width: 1023px)')
  })

  it('全局样式里的紧凑布局媒体查询与判据是同一个断点 (断点写在几处, 改要一起改)', async () => {
    const mod = await loadModule()
    const breakpoint = /^\(max-width: (\d+)px\)$/.exec(mod.COMPACT_MEDIA_QUERY)?.[1]
    expect(breakpoint).toBe('1023')
    for (const file of [
      '../../../src/renderer/styles/globals.css',
      '../../../src/renderer/components/ToastContainer.css',
    ]) {
      const css = readFileSync(path.join(import.meta.dirname, file), 'utf8')
      const queries = [...css.matchAll(/@media \(max-width: (\d+)px\)/g)].map((match) => match[1])
      // 两处样式各只有紧凑布局这一条按宽度收窄的查询; 多出来一条就是有人另起了一个断点
      expect(queries, file).toEqual([breakpoint])
    }
  })

  it('渲染层不再借 Tailwind 的 max-md: 当「紧凑布局」用 (md 是 ≥768px, 平板竖屏已经过了它)', () => {
    // 只认类名里的: 注释里提到 max-md: 不算 (说明「为什么不这么写」的注释里就会有它)
    const usesMaxMdVariant = (source: string): boolean =>
      source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^[ \t]*\/\/.*$/gm, '')
        .includes('max-md:')
    // 先放对照, 再信下面的「0 处」
    expect(usesMaxMdVariant("cn('px-1', 'max-md:min-h-10')")).toBe(true)
    expect(usesMaxMdVariant('// 不借 max-md:\nconst a = 1')).toBe(false)
    expect(usesMaxMdVariant('/* max-md: */ const a = 1')).toBe(false)

    const offenders: string[] = []
    let scanned = 0
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') walk(full)
          continue
        }
        if (!/\.(tsx|ts)$/.test(entry.name) || entry.name.includes('.test.')) continue
        scanned += 1
        if (usesMaxMdVariant(readFileSync(full, 'utf8'))) offenders.push(path.relative(import.meta.dirname, full))
      }
    }
    walk(path.join(import.meta.dirname, '../../../src/renderer'))
    // 扫到的得是整个渲染层, 不是空目录
    expect(scanned).toBeGreaterThan(200)
    // 断点从 767px 提到 1023px 之后 (ADR 0025), 「窄屏才生效」的写法一律跟着 useCompactLayout 走
    expect(offenders).toEqual([])
  })

  it('紧凑布局下的 toast 最宽 24rem: 手机上照旧接近整屏, 平板竖屏上不铺成整行的长条盖住页头', () => {
    const css = readFileSync(
      path.join(import.meta.dirname, '../../../src/renderer/components/ToastContainer.css'),
      'utf8',
    )
    const compactBlock = /@media \(max-width: 1023px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    // 先放对照: 这一段得是真读到了那块样式, 不是空串
    expect(compactBlock).toContain('.toast-container')
    expect(compactBlock).toContain('top: calc(var(--ea-vv-top, 0px) + 3.5rem)')
    expect(compactBlock).toContain('width: calc(100% - 24px)')
    expect(compactBlock).toContain('max-width: 24rem')
    // 铺满整行 (两侧钉死、不限宽) 的旧写法不能回来
    expect(compactBlock).not.toMatch(/left: 12px|max-width: none/)
  })

  it('跨过断点时自动更新 (旋转、拖窗口)', async () => {
    const media = installMatchMedia(false)
    const mod = await loadModule()
    const { result } = renderHook(() => mod.useCompactLayout())
    expect(result.current).toBe(false)
    act(() => media.set(true))
    expect(result.current).toBe(true)
    act(() => media.set(false))
    expect(result.current).toBe(false)
  })

  it('退订后不再通知; 多个订阅者共用同一条查询', async () => {
    const media = installMatchMedia(false)
    const mod = await loadModule()
    const first = renderHook(() => mod.useCompactLayout())
    const second = renderHook(() => mod.useCompactLayout())
    expect(media.queries).toHaveLength(1)
    first.unmount()
    act(() => media.set(true))
    expect(second.result.current).toBe(true)
  })

  it('startViewportMarker 给 <html> 打标记并跟着断点走', async () => {
    const media = installMatchMedia(false)
    const mod = await loadModule()
    mod.startViewportMarker()
    expect(document.documentElement.dataset.viewport).toBe('regular')
    act(() => media.set(true))
    expect(document.documentElement.dataset.viewport).toBe('compact')
    delete document.documentElement.dataset.viewport
  })
})
