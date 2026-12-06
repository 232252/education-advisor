// =============================================================
// MainLayout — 视口窄于 768px 时改走 CompactShell (ADR 0015), 桌面分支原样
// 覆盖: 紧凑布局下没有侧边栏、有底部标签栏、页面内容照常渲染;
//       桌面布局下有侧边栏、没有紧凑外壳
// =============================================================

import { cleanup, render, screen, within } from '@testing-library/react'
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

import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { setWebUiCapabilities } from '../../../src/renderer/lib/runtime-env'
import { MainLayout } from '../../../src/renderer/layouts/MainLayout'

function renderLayout(initial = '/students') {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route element={<MainLayout />}>
          <Route path="*" element={<div data-testid="page">页面内容</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

describe('MainLayout 按视口选外壳', () => {
  beforeEach(() => setWebUiCapabilities(['public-read', 'business-write']))
  afterEach(cleanup)

  it('紧凑布局: 没有侧边栏, 有底部标签栏与顶栏, 页面照常渲染', () => {
    layout.compact = true
    renderLayout('/students')
    expect(screen.getByTestId('compact-shell')).toBeTruthy()
    expect(screen.getByTestId('compact-tabbar')).toBeTruthy()
    expect(within(screen.getByTestId('compact-topbar')).getByRole('heading').textContent?.trim()).toBe('学生')
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.getByTestId('page').textContent).toBe('页面内容')
    // 页面出口自带 <main>, 外壳的内容区是它的直接父级、自己不再是 <main>:
    // 套成两层 <main> 不合规, 页面的高度链条也是在那一层断的 (探针的 compact-content 认的就是这一层)
    const content = screen.getByTestId('compact-content')
    expect(document.querySelectorAll('main')).toHaveLength(1)
    expect(content.querySelector(':scope > main')).toBeTruthy()
  })

  it('桌面布局: 有侧边栏, 没有紧凑外壳', () => {
    layout.compact = false
    renderLayout('/students')
    expect(screen.queryByTestId('compact-shell')).toBeNull()
    expect(screen.queryByTestId('compact-tabbar')).toBeNull()
    expect(screen.getByRole('complementary')).toBeTruthy()
    // 与 verify:webui:boot 认「桌面侧边栏」用的是同一种链接 (那里是 HashRouter, 这里是 MemoryRouter, 只差一个 #)
    expect(document.querySelector('aside nav a[href$="/students"]')).toBeTruthy()
    expect(screen.getByRole('link', { name: /学生/ })).toBeTruthy()
    expect(screen.getByTestId('page').textContent).toBe('页面内容')
  })
})
