// =============================================================
// GradingModelCard — 模型页的「批改作业模型」卡
// 契约:
//  ① 不单独配置时,下拉第一项写「跟随当前模型」,并写明跟随的是哪一个、它收不收图片
//     (批改要看试卷图片;主进程没单独配置时同样跟随当前模型);
//     当前模型不收图片 → 醒目提示,让教师在这里单独选一个;
//  ② 已经单独配置时不显示跟随说明;
//  ③ 显式选服务商 + 视觉模型:写 grading.provider / grading.model(行为不变),只列支持图片的模型。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

function mount() {
  const utils = render(
    <GradingModelCard
      providers={PROVIDERS}
      modelsMap={{ 'minimax-cn': [VISION, TEXT_ONLY] }}
      modelsLoading={{}}
      onRefreshModels={vi.fn(async () => {})}
    />,
  )
  return { ...utils, text: () => utils.container.textContent ?? '' }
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
