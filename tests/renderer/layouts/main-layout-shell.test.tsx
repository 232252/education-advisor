// =============================================================
// MainLayout — 视口窄于 1024px (手机、平板竖屏) 时走紧凑外壳 (ADR 0015, 断点见 ADR 0025), 桌面分支原样
// 覆盖: 紧凑布局下没有侧边栏、有顶栏与底部标签栏、页面内容照常渲染、
//       底部四个常用标签 + 「更多」的全屏清单、实验室受总开关控制、进了页面清单就收起、顶栏标题跟随当前页面;
//       桌面布局下有侧边栏、没有紧凑外壳、结构与类名逐字节不变;
//       跨过断点 (平板转屏、拖窗口) 时页面出口不重挂载 —— 页面里的状态还在
// =============================================================

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const layout = vi.hoisted(() => ({ compact: true }))
vi.mock('../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    channels: {
      list: () => Promise.resolve([]),
      onStatusUpdate: () => () => {},
    },
    remoteAccess: {
      status: () =>
        Promise.resolve({
          enabled: false,
          state: 'disabled',
          relayUrl: '',
          deviceId: null,
          pairing: null,
          pairingExpiresAt: null,
          controllerEpoch: null,
          connectionMode: 'offline',
          error: null,
        }),
    },
  }),
  errText: (e: unknown) => String(e),
}))
vi.mock('../../../src/renderer/stores/toastStore', async () => (await import('../helpers/mock-toast')).mockToastStore)

import { useEffect, useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { setWebUiCapabilities } from '../../../src/renderer/lib/runtime-env'
import { MainLayout } from '../../../src/renderer/layouts/MainLayout'
import { useLabSwitchStore } from '../../../src/renderer/stores/labSwitchStore'

/** 路由落到哪一页 */
function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

const mounts = { count: 0 }
/** 带一点自己的状态的页面: 点一下记一个「选中的」名字 (像批改页选中的任务、学生页选中的学生) */
function StatefulPage() {
  const [picked, setPicked] = useState('')
  useEffect(() => {
    mounts.count += 1
  }, [])
  return (
    <div data-testid="page">
      <output data-testid="picked">{picked}</output>
      <button type="button" onClick={() => setPicked('12 月 8 日单元测试')}>
        选中
      </button>
    </div>
  )
}

function tree(initial = '/students', stateful = false) {
  return (
    <MemoryRouter initialEntries={[initial]}>
      {/* 放在路由外面、跟着地址变: 看「从清单里进了页面」时地址走到了哪 */}
      <Where />
      <Routes>
        <Route element={<MainLayout />}>
          <Route path="*" element={stateful ? <StatefulPage /> : <div data-testid="page">页面内容</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  )
}

function renderLayout(initial = '/students', stateful = false) {
  return render(tree(initial, stateful))
}

const tabbar = () => screen.getByTestId('compact-tabbar')
const moreSheet = () => screen.queryByTestId('compact-more-sheet')
const pageOutlet = () => document.querySelector('main')
const layoutRoot = () => pageOutlet()?.parentElement ?? null

describe('MainLayout 按视口选外壳', () => {
  beforeEach(() => setWebUiCapabilities(['public-read', 'business-write']))
  afterEach(cleanup)

  it('紧凑布局: 没有侧边栏, 有顶部栏与底部标签栏, 页面照常渲染', () => {
    layout.compact = true
    renderLayout('/students')
    const shell = screen.getByTestId('compact-shell')
    expect(within(screen.getByTestId('compact-topbar')).getByRole('heading').textContent?.trim()).toBe('学生')
    expect(tabbar()).toBeTruthy()
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.getByTestId('page').textContent).toBe('页面内容')
    // 内容区就是页面出口那层 <main> (带 compact-content 标记, 探针量内容区认的是它), 直接挂在外壳根上:
    // 页面的高度链条从它接上外壳; 套成两层 <main> 不合规
    expect(document.querySelectorAll('main')).toHaveLength(1)
    const content = screen.getByTestId('compact-content')
    expect(content.tagName).toBe('MAIN')
    expect(shell.querySelector(':scope > main[data-testid="compact-content"]')).toBe(content)
  })

  it('紧凑布局的外壳根: 占满可视视口的纵向排布 (类名钉住, 软键盘靠它收缩)', () => {
    layout.compact = true
    renderLayout('/students')
    expect(screen.getByTestId('compact-shell').className).toBe(
      'fixed inset-x-0 top-[var(--ea-vv-top,0px)] flex h-[var(--ea-vv-height,100dvh)] flex-col bg-canvas text-gray-900 dark:text-gray-100',
    )
    // 根下只有四样: 顶部栏、页面出口、底部标签栏 (「更多」清单开着时才多出它)
    expect([...(layoutRoot()?.children ?? [])].map((el) => el.tagName)).toEqual(['HEADER', 'MAIN', 'NAV'])
  })

  it('桌面布局: 有侧边栏, 没有紧凑外壳; 结构与类名逐字节不变 (ADR 0015)', () => {
    layout.compact = false
    renderLayout('/students')
    expect(screen.queryByTestId('compact-shell')).toBeNull()
    expect(screen.queryByTestId('compact-tabbar')).toBeNull()
    expect(screen.queryByTestId('compact-topbar')).toBeNull()
    expect(screen.queryByTestId('compact-content')).toBeNull()
    expect(screen.getByRole('complementary')).toBeTruthy()
    // 与 verify:webui:boot 认「桌面侧边栏」用的是同一种链接 (那里是 HashRouter, 这里是 MemoryRouter, 只差一个 #)
    expect(document.querySelector('aside nav a[href$="/students"]')).toBeTruthy()
    expect(screen.getByRole('link', { name: /学生/ })).toBeTruthy()
    expect(screen.getByTestId('page').textContent).toBe('页面内容')
    // 根 > [侧边栏, 页面出口]: 页面出口 <main> 是根的直接子级, 中间不多包一层
    const root = layoutRoot()
    expect(root?.getAttribute('data-testid')).toBeNull()
    expect(root?.className).toBe('flex h-screen bg-canvas text-gray-900 dark:text-gray-100')
    expect([...(root?.children ?? [])].map((el) => el.tagName)).toEqual(['ASIDE', 'MAIN'])
    expect(pageOutlet()?.className).toBe('flex-1 min-h-0 overflow-hidden')
  })

  it('跨过断点 (平板转屏、拖窗口): 外壳换了, 页面出口不重挂载, 页面里的状态还在', () => {
    layout.compact = true
    mounts.count = 0
    const view = renderLayout('/students', true)
    const outletBefore = pageOutlet()
    const pageBefore = screen.getByTestId('page')
    fireEvent.click(screen.getByRole('button', { name: '选中' }))
    expect(screen.getByTestId('picked').textContent).toBe('12 月 8 日单元测试')

    // 竖屏 → 横屏: 紧凑外壳换成桌面外壳。整棵树只有 layout.compact 变了
    act(() => {
      layout.compact = false
      view.rerender(tree('/students', true))
    })
    expect(screen.queryByTestId('compact-shell')).toBeNull()
    expect(screen.getByRole('complementary')).toBeTruthy()
    expect(pageOutlet()).toBe(outletBefore)
    expect(screen.getByTestId('page')).toBe(pageBefore)
    expect(screen.getByTestId('picked').textContent).toBe('12 月 8 日单元测试')

    // 横屏 → 竖屏: 换回紧凑外壳, 页面还是原来那一个
    act(() => {
      layout.compact = true
      view.rerender(tree('/students', true))
    })
    expect(screen.getByTestId('compact-shell')).toBeTruthy()
    expect(pageOutlet()).toBe(outletBefore)
    expect(screen.getByTestId('page')).toBe(pageBefore)
    expect(screen.getByTestId('picked').textContent).toBe('12 月 8 日单元测试')
    expect(mounts.count).toBe(1)
  })
})

describe('紧凑外壳的底部标签栏与「更多」', () => {
  beforeEach(() => setWebUiCapabilities(['public-read', 'business-write']))
  afterEach(() => cleanup())

  it('底部标签栏: 四个常用入口 + 「更多」, 没有侧边栏', () => {
    layout.compact = true
    renderLayout('/chat')
    expect(screen.queryByRole('complementary')).toBeNull()
    const links = within(tabbar()).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/dashboard', '/chat', '/students', '/academics'])
    expect(screen.getByTestId('compact-more')).toBeTruthy()
    expect(moreSheet()).toBeNull()
  })

  it('顶栏标题是当前页面; 内容区渲染页面', () => {
    layout.compact = true
    renderLayout('/students')
    const topbar = within(screen.getByTestId('compact-topbar'))
    expect(topbar.getByRole('heading').textContent?.trim()).toBe('学生')
    expect(screen.getByTestId('page').textContent).toBe('页面内容')
  })

  it('「更多」是全屏清单: 列出标签栏之外的全部页面, 再点一次收起', () => {
    layout.compact = true
    renderLayout('/chat')
    fireEvent.click(screen.getByTestId('compact-more'))
    const rows = within(screen.getByTestId('compact-more-pages')).getAllByRole('link')
    expect(rows.map((a) => a.getAttribute('href'))).toEqual([
      '/classes',
      '/grading',
      '/lab',
      '/agents',
      '/models',
      '/skills',
      '/scheduler',
      '/privacy',
      '/reports',
      '/settings',
    ])
    expect(screen.getByTestId('compact-more').getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByTestId('sheet-back'))
    expect(moreSheet()).toBeNull()
  })

  it('实验室总开关关掉时, 清单里没有实验室', () => {
    useLabSwitchStore.getState().setLabEnabled(false)
    layout.compact = true
    renderLayout('/chat')
    fireEvent.click(screen.getByTestId('compact-more'))
    const rows = within(screen.getByTestId('compact-more-pages')).getAllByRole('link')
    expect(rows.map((a) => a.getAttribute('href'))).not.toContain('/lab')
    expect(rows).toHaveLength(9)
    useLabSwitchStore.getState().setLabEnabled(true)
  })

  it('从清单里进了页面, 清单收起', () => {
    layout.compact = true
    renderLayout('/chat')
    fireEvent.click(screen.getByTestId('compact-more'))
    fireEvent.click(within(screen.getByTestId('compact-more-pages')).getByText('设置'))
    expect(screen.getByTestId('where').textContent).toBe('/settings')
    expect(moreSheet()).toBeNull()
  })
})
