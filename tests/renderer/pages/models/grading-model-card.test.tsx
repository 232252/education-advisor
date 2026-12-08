// =============================================================
// GradingModelCard — 模型页的「批改作业模型」卡
// 契约:
//  ① 不单独配置时,下拉第一项写「跟随当前模型」,并写明跟随的是哪一个、它收不收图片
//     (批改要看试卷图片;主进程没单独配置时同样跟随当前模型);
//     当前模型不收图片 → 醒目提示,让教师在这里单独选一个;
//  ② 已经单独配置时不显示跟随说明;
//  ③ 显式选服务商 + 视觉模型:写 grading.provider / grading.model(行为不变),只列支持图片的模型。
//  ④ 这张卡不等服务商列表加载完就画:单独配置了服务商而列表还在加载时写「加载模型中...」,
//     不闪「暂无已知视觉模型」; 加载完还没有才提示。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import type { ModelInfo, ProviderInfo } from '@shared/types'

const mocks = vi.hoisted(() => ({
  getDshRoute: vi.fn(),
  listModels: vi.fn(),
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    ai: { getDshRoute: mocks.getDshRoute, listModels: mocks.listModels },
    settings: { get: mocks.settingsGet, set: mocks.settingsSet },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { GradingModelCard } from '../../../../src/renderer/pages/Models/components/GradingModelCard'

const PROVIDERS: ProviderInfo[] = [
  { id: 'minimax-cn', name: 'MiniMax（中国）', supportsOAuth: false, hasApiKey: true, modelCount: 2 },
]
const VISION: ModelInfo = {
  id: 'MiniMax-M3.1-Flash',
  name: 'MiniMax-M3.1-Flash',
  providerId: 'minimax-cn',
  api: 'anthropic-messages',
  contextWindow: 1_000_000,
  maxOutputTokens: 512_000,
  costPerInputToken: 0,
  costPerOutputToken: 0,
  costCacheRead: 0,
  costCacheWrite: 0,
  supportsReasoning: true,
  supportsImage: true,
  baseUrl: '',
}
const TEXT_ONLY: ModelInfo = { ...VISION, id: 'text-only', name: 'Text Only', supportsImage: false }

type CardProps = ComponentProps<typeof GradingModelCard>

function mount(overrides: Partial<CardProps> = {}) {
  const props: CardProps = {
    providers: PROVIDERS,
    modelsMap: { 'minimax-cn': [VISION, TEXT_ONLY] },
    modelsLoading: {},
    providersLoading: false,
    onRefreshModels: vi.fn(async () => {}),
    ...overrides,
  }
  const utils = render(<GradingModelCard {...props} />)
  return { ...utils, props, text: () => utils.container.textContent ?? '' }
}

/** 等「跟随当前模型」那一行读完 dsh 的当前模型与目录 */
async function followLine() {
  return screen.findByTestId('grading-follow', undefined, { timeout: 3000 })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settingsGet.mockResolvedValue({ grading: { provider: '', model: '', provider2: '', model2: '' } })
  mocks.settingsSet.mockResolvedValue({ success: true })
  mocks.getDshRoute.mockResolvedValue({ provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' })
  mocks.listModels.mockResolvedValue([VISION, TEXT_ONLY])
})

afterEach(() => {
  cleanup()
})

describe('GradingModelCard — 跟随当前模型', () => {
  it('不单独配置:写「跟随当前模型」,并列出跟随的是哪个、它收图片', async () => {
    const { text } = mount()
    const line = await followLine()
    // 先出「跟随谁」,目录回来后才补「收不收图片」
    await waitFor(() => expect(line.textContent).toContain('（支持图片）'))
    expect(line.textContent).toMatch(/现在跟随：MiniMax（中国） \/ MiniMax-M3\.1-Flash/)
    expect(text()).not.toContain('跟随高质量模型')
    expect(screen.getAllByRole('option', { name: '跟随当前模型' }).length).toBeGreaterThan(0)
  })

  it('当前模型不收图片:醒目提示单独选一个视觉模型', async () => {
    mocks.getDshRoute.mockResolvedValue({ provider: 'minimax-cn', model: 'text-only' })
    mount()
    const line = await followLine()
    await waitFor(() =>
      expect(line.textContent).toContain(
        '当前模型不支持图片输入——批改前请在下面单独选一个支持图片的模型。',
      ),
    )
    expect(line.textContent).not.toContain('（支持图片）')
  })

  it('还没有选当前模型:如实说', async () => {
    mocks.getDshRoute.mockResolvedValue(null)
    mocks.settingsGet.mockResolvedValue({ models: {}, grading: { provider: '', model: '' } })
    mount()
    const line = await followLine()
    expect(line.textContent).toContain('还没有选当前模型。')
  })

  it('已经单独配置:不显示跟随说明', async () => {
    mocks.settingsGet.mockResolvedValue({ grading: { provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' } })
    const { text } = mount()
    await waitFor(() =>
      expect((screen.getByLabelText('服务商') as HTMLSelectElement).value).toBe('minimax-cn'),
    )
    expect(screen.queryByTestId('grading-follow')).toBeNull()
    expect(text()).not.toContain('现在跟随')
  })
})

describe('GradingModelCard — 单独配置(行为不变)', () => {
  it('选服务商清空模型、选模型只列支持图片的,都写回 settings', async () => {
    mount()
    await followLine()
    fireEvent.change(screen.getByLabelText('服务商'), { target: { value: 'minimax-cn' } })
    await waitFor(() => expect(mocks.settingsSet).toHaveBeenCalledWith('grading.provider', 'minimax-cn'))
    expect(mocks.settingsSet).toHaveBeenCalledWith('grading.model', '')
    const modelSelect = (await screen.findByLabelText('视觉模型')) as HTMLSelectElement
    expect([...modelSelect.options].map((o) => o.textContent)).toEqual([
      '请选择...',
      'MiniMax-M3.1-Flash (输入 免费 / 输出 免费)',
    ])
    fireEvent.change(modelSelect, { target: { value: 'MiniMax-M3.1-Flash' } })
    await waitFor(() =>
      expect(mocks.settingsSet).toHaveBeenLastCalledWith('grading.model', 'MiniMax-M3.1-Flash'),
    )
  })
})

describe('GradingModelCard — 服务商列表还在加载的时候', () => {
  it('单独配置了服务商: 写「加载模型中...」, 不闪「暂无已知视觉模型」; 加载完还没有才提示', async () => {
    // 主模型和双评的第二模型都单独配了服务商
    mocks.settingsGet.mockResolvedValue({
      grading: { provider: 'minimax-cn', model: '', provider2: 'minimax-cn', model2: '' },
    })
    const { rerender, props, text } = mount({ providersLoading: true, modelsMap: {} })
    await waitFor(() =>
      expect((screen.getByLabelText('服务商') as HTMLSelectElement).value).toBe('minimax-cn'),
    )
    const count = (needle: string) => text().split(needle).length - 1
    expect(count('加载模型中...')).toBe(2)
    expect(count('该服务商暂无已知视觉模型')).toBe(0)
    // 「刷新模型列表」这时候不能点(点了也是白拉)
    for (const button of screen.getAllByLabelText('刷新模型列表') as HTMLButtonElement[]) {
      expect(button.disabled).toBe(true)
    }

    rerender(<GradingModelCard {...props} providersLoading={false} />)
    await waitFor(() => expect(count('该服务商暂无已知视觉模型')).toBe(2))
    expect(count('加载模型中...')).toBe(0)
  })
})

// 排布的高矮宽窄 jsdom 量不出来,这里只钉类名;真实窗口里 390 宽看过截图(见 QUALITY_LOOP batch 284)
describe('GradingModelCard — 窄屏下「标签 + 下拉」的排布(类名)', () => {
  it('放不下时下拉整行换行,标签不被挤成一个字一行', async () => {
    mocks.settingsGet.mockResolvedValue({
      grading: { provider: 'minimax-cn', model: '', provider2: 'minimax-cn', model2: '' },
    })
    mount()
    // 第二模型的下拉,读屏的名字带着「第二模型的」,看得见的标签仍是「视觉模型」
    const rows: Array<[name: string, label: string]> = [
      ['服务商', '服务商'],
      ['视觉模型', '视觉模型'],
      ['第二模型的服务商', '第二模型的服务商'],
      ['第二模型的视觉模型', '视觉模型'],
    ]
    for (const [name, labelText] of rows) {
      const select = await screen.findByLabelText(name)
      const row = select.parentElement as HTMLElement
      expect(row.className, `${name} 这一行要能换行`).toMatch(/\bflex-wrap\b/)
      const label = row.querySelector('span') as HTMLElement
      expect(label.textContent?.trim()).toBe(labelText)
      expect(label.className, `${name} 的标签不许被挤窄`).toMatch(/\bshrink-0\b/)
    }
  })
})
