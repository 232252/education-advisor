// =============================================================
// CompactShell — 紧凑布局的外壳 (ADR 0015)
// 覆盖: 底部四个常用标签 + 「更多」、「更多」的全屏清单列出其余页面、
//       实验室受总开关控制、进了页面清单就收起、顶栏标题跟随当前页面
// =============================================================

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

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

import { setWebUiCapabilities } from '../../../src/renderer/lib/runtime-env'
import { useLabSwitchStore } from '../../../src/renderer/stores/labSwitchStore'
import { CompactShell } from '../../../src/renderer/layouts/CompactShell'

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

function renderShell(initial = '/chat', labEnabled = true) {
  useLabSwitchStore.getState().setLabEnabled(labEnabled)
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route
          path="*"
          element={
            <CompactShell
              logoStatus="idle"
              agents={[]}
              chatStreaming={false}
              onOpenPalette={vi.fn()}
            >
              <Where />
            </CompactShell>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
}

const tabbar = () => screen.getByTestId('compact-tabbar')
const moreSheet = () => screen.queryByTestId('compact-more-sheet')

describe('CompactShell', () => {
  beforeEach(() => {
    setWebUiCapabilities(['public-read', 'business-write'])
  })
  afterEach(() => cleanup())

  it('底部标签栏: 四个常用入口 + 「更多」, 没有侧边栏', () => {
    renderShell()
    expect(screen.queryByRole('complementary')).toBeNull()
    const links = within(tabbar()).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/dashboard',
      '/chat',
      '/students',
      '/academics',
    ])
    expect(screen.getByTestId('compact-more')).toBeTruthy()
    expect(moreSheet()).toBeNull()
  })

  it('顶栏标题是当前页面; 内容区渲染页面', () => {
    renderShell('/students')
    const topbar = within(screen.getByTestId('compact-topbar'))
    expect(topbar.getByRole('heading').textContent?.trim()).toBe('学生')
    expect(screen.getByTestId('where').textContent).toBe('/students')
  })

  it('「更多」是全屏清单: 列出标签栏之外的全部页面, 再点一次收起', () => {
    renderShell()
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
    renderShell('/chat', false)
    fireEvent.click(screen.getByTestId('compact-more'))
    const rows = within(screen.getByTestId('compact-more-pages')).getAllByRole('link')
    expect(rows.map((a) => a.getAttribute('href'))).not.toContain('/lab')
    expect(rows).toHaveLength(9)
  })

  it('从清单里进了页面, 清单收起', () => {
    renderShell()
    fireEvent.click(screen.getByTestId('compact-more'))
    fireEvent.click(within(screen.getByTestId('compact-more-pages')).getByText('设置'))
    expect(screen.getByTestId('where').textContent).toBe('/settings')
    expect(moreSheet()).toBeNull()
  })
})
