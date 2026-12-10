// =============================================================
// ModelSelector — 触发按钮的点按区域跟着紧凑布局走 (ADR 0015)
// 这个按钮不走 btnStyle, 原来只有 30px 上下; 紧凑布局下补到 40px。
// 断点从 767px 提到 1023px 之后 (ADR 0025), Tailwind 的 md 断点 (≥768px) 不再等于「非紧凑布局」:
// 平板竖屏 (768–1023) 是紧凑布局, 却已经过了 md —— 借 max-md: 写的点按区域在那里会丢。
// 所以这里钉的是: 类名跟着 useCompactLayout 走, 而不是跟着 md 断点走。
// =============================================================

import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../helpers/window-api'

const layout = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

const listProvidersMock = vi.fn()
const listModelsMock = vi.fn()
const settingsGetMock = vi.fn()

vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  listProvidersMock.mockResolvedValue([
    { id: 'p1', name: 'P1', modelCount: 1, hasApiKey: true, hidden: false, supportsOAuth: false },
  ])
  listModelsMock.mockResolvedValue([{ id: 'm1', name: 'M1' }])
  settingsGetMock.mockResolvedValue({ models: {} })
  setWindowApi({
    ai: { listProviders: listProvidersMock, listModels: listModelsMock },
    settings: { get: settingsGetMock },
  })
})

afterEach(() => {
  clearWindowApi()
})

import { ModelSelector } from '../../../src/renderer/components/ModelSelector'

const triggerClasses = (): string[] => {
  const { getByRole } = render(
    <ModelSelector selectedProvider="p1" selectedModel="m1" onSelect={() => {}} label="更换模型" />,
  )
  // 按钮里还有两个带无障碍名称的图标, 按「包含」找
  return getByRole('button', { name: /更换模型/ }).className.split(/\s+/)
}

describe('ModelSelector — 触发按钮的点按区域跟着紧凑布局走', () => {
  it('紧凑布局 (手机、平板竖屏) 下不低于 40px', () => {
    layout.compact = true
    expect(triggerClasses()).toContain('min-h-10')
  })

  it('桌面布局下不加这个类 (外观不变)', () => {
    layout.compact = false
    expect(triggerClasses()).not.toContain('min-h-10')
  })

  // 它 (≥768px) 与紧凑布局的断点 (≥1024px) 不是一回事: 平板竖屏已经过了 md, 却是紧凑布局
  it.each([
    [true],
    [false],
  ])('不再借 Tailwind 的 md / max-md 断点 (紧凑布局 = %s)', (compact) => {
    layout.compact = compact
    expect(triggerClasses().filter((name) => /^(max-)?md:/.test(name))).toEqual([])
  })
})
