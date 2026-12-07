// =============================================================
// ModelsPage — 「模型与对话」页的服务商区(整页编排, 桌面 + 紧凑布局)
// 契约:
//  ① 服务商是一张列表: 已配置的排前面, 已隐藏的不在「全部」里;
//     一次只展开一张编辑卡, 点同一行收起;
//  ② 筛选条点「已隐藏」才列出隐藏的; 展开后编辑卡里给「取消隐藏」;
//  ③ 搜索 / 筛选筛空了 → 空状态里有「清空搜索与筛选」, 点了回到全部;
//     本来就没有服务商时同样是空状态, 但没有这个按钮;
//  ④ 紧凑布局 (ADR 0015): 展开的服务商进全屏抽屉 (role=dialog), 模型表改堆叠卡片,
//     页面里没有表格; 返回键关抽屉。桌面仍是贴在行下面的编辑卡 + 表格。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, ProviderInfo } from '@shared/types'

const layout = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async () =>
  (await import('../../helpers/models-api-mock')).mockIpcClient,
)
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)
// 这几块各有自己的用例; 整页用例只看服务商区
vi.mock('../../../../src/renderer/pages/Models/LocalModelsSection', () => ({
  LocalModelsSection: () => null,
}))
vi.mock('../../../../src/renderer/pages/Models/components/GradingModelCard', () => ({
  GradingModelCard: () => null,
}))
vi.mock('../../../../src/renderer/pages/Models/components/AgentRuntimeConfig', () => ({
  AgentRuntimeConfig: () => null,
}))

import { toastMocks } from '../../helpers/mock-toast'
import { modelsApiMocks, resetModelsApiMocks, setDshRoute } from '../../helpers/models-api-mock'
import { ModelsPage } from '../../../../src/renderer/pages/Models/ModelsPage'
import { useChatStore } from '../../../../src/renderer/stores/chat/store'

function providerInfo(p: Partial<ProviderInfo> & { id: string }): ProviderInfo {
  return { name: p.id, supportsOAuth: false, hasApiKey: false, modelCount: 0, ...p }
}

const FIXTURE: ProviderInfo[] = [
  providerInfo({ id: 'openai', name: 'OpenAI', hasApiKey: true, modelCount: 1 }),
  providerInfo({ id: 'anthropic', name: 'Anthropic', modelCount: 1 }),
  providerInfo({ id: 'hidden-one', name: 'Hidden One', hidden: true }),
]

const GPT: ModelInfo = {
  id: 'gpt-5',
  name: 'GPT-5',
  providerId: 'openai',
  api: 'openai-responses',
  contextWindow: 400_000,
  maxOutputTokens: 128_000,
  costPerInputToken: 0,
  costPerOutputToken: 0,
  costCacheRead: 0,
  costCacheWrite: 0,
  supportsReasoning: true,
  supportsImage: true,
  reasoningLevels: ['off', 'low', 'medium', 'high'],
  baseUrl: '',
}
const CLAUDE: ModelInfo = { ...GPT, id: 'claude-x', name: 'Claude X', providerId: 'anthropic' }

const row = (id: string) => screen.getByTestId(`provider-row-${id}`)
const queryRow = (id: string) => screen.queryByTestId(`provider-row-${id}`)
const searchBox = () => screen.getByPlaceholderText('搜索服务商…') as HTMLInputElement

async function renderPage() {
  render(<ModelsPage />)
  // 等服务商列表出来(首载是异步的)
  await waitFor(() => expect(queryRow('openai')).toBeTruthy())
}

beforeEach(() => {
  resetModelsApiMocks()
  layout.compact = false
  modelsApiMocks.listProviders.mockResolvedValue(FIXTURE)
  modelsApiMocks.listModels.mockImplementation(async (providerId: string) =>
    providerId === 'openai' ? [GPT] : providerId === 'anthropic' ? [CLAUDE] : [],
  )
  useChatStore.setState({
    currentProvider: '',
    currentModel: '',
    thinkingLevel: 'off',
    _thinkingLevelPicked: false,
    _modelPickSeq: 0,
  } as never)
})
afterEach(() => {
  cleanup()
})

describe('ModelsPage — 服务商列表(桌面)', () => {
  it('一张列表: 已配置的排前面, 已隐藏的不在「全部」里; 当前模型那一家有标记', async () => {
    setDshRoute({ provider: 'anthropic', model: 'claude-x' })
    await renderPage()

    expect(screen.getAllByTestId(/^provider-row-/).map((r) => r.getAttribute('data-testid'))).toEqual([
      'provider-row-openai',
      'provider-row-anthropic',
    ])
    expect(queryRow('hidden-one')).toBeNull()
    await waitFor(() => expect(row('anthropic').textContent).toContain('当前模型'))
    expect(row('openai').textContent).not.toContain('当前模型')
    // 筛选条上的数字
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '全部 (2)',
      '已配置 (1)',
      '未配置 (1)',
      '已隐藏 (1)',
    ])
  })

  it('一次只展开一张编辑卡: 点一行展开这家, 点另一行换成那家, 再点同一行收起', async () => {
    await renderPage()
    expect(screen.queryByLabelText('API Key')).toBeNull()

    fireEvent.click(row('openai'))
    await waitFor(() => expect(screen.getByLabelText('API Key').id).toBe('apikey-openai'))
    expect(row('openai').getAttribute('aria-expanded')).toBe('true')
    // 编辑卡里是这家的模型表
    await waitFor(() => expect(screen.getByText('GPT-5')).toBeTruthy())

    fireEvent.click(row('anthropic'))
    await waitFor(() => expect(screen.getByLabelText('API Key').id).toBe('apikey-anthropic'))
    expect(screen.getAllByLabelText('API Key')).toHaveLength(1)
    expect(row('openai').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('GPT-5')).toBeNull()
    await waitFor(() => expect(screen.getByText('Claude X')).toBeTruthy())

    fireEvent.click(row('anthropic'))
    await waitFor(() => expect(screen.queryByLabelText('API Key')).toBeNull())
    expect(row('anthropic').getAttribute('aria-expanded')).toBe('false')
  })

  it('编辑卡里输入密钥 → 测试连接: 走这家服务商的回调', async () => {
    await renderPage()
    fireEvent.click(row('anthropic'))
    const input = await screen.findByLabelText('API Key')
    fireEvent.change(input, { target: { value: 'sk-ant-new' } })
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }))

    await waitFor(() => expect(modelsApiMocks.testConnection).toHaveBeenCalledTimes(1))
    expect(modelsApiMocks.testConnection).toHaveBeenCalledWith('anthropic', 'sk-ant-new')
    // 连上了 → 新输入的密钥存盘
    await waitFor(() => expect(modelsApiMocks.setApiKey).toHaveBeenCalledWith('anthropic', 'sk-ant-new'))
    await screen.findByText('连接成功 (1ms) [m]')
  })

  it('筛选条点「已隐藏」才列出隐藏的; 展开后编辑卡里给「取消隐藏」', async () => {
    // 这一家确实在设置的隐藏名单里(与服务商列表上的 hidden 标记对得上)
    modelsApiMocks.settingsGet.mockResolvedValue({ models: { providerBlacklist: ['hidden-one'] } })
    await renderPage()
    expect(queryRow('hidden-one')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '已隐藏 (1)' }))
    expect(row('hidden-one').textContent).toContain('已隐藏')
    expect(queryRow('openai')).toBeNull()

    fireEvent.click(row('hidden-one'))
    fireEvent.click(await screen.findByRole('button', { name: '取消隐藏' }))
    await waitFor(() =>
      expect(modelsApiMocks.settingsSet).toHaveBeenCalledWith('models.providerBlacklist', []),
    )
    expect(toastMocks.success.mock.calls.some((call) => String(call[0]).includes('已取消隐藏'))).toBe(
      true,
    )
  })

  it('搜索匹配服务商名; 筛空了给空状态和「清空搜索与筛选」, 点了回到全部', async () => {
    await renderPage()
    fireEvent.change(searchBox(), { target: { value: 'anth' } })
    await waitFor(() => expect(queryRow('openai')).toBeNull())
    expect(row('anthropic')).toBeTruthy()

    fireEvent.change(searchBox(), { target: { value: 'zzz-no-match' } })
    await screen.findByText('没有匹配的服务商')
    expect(queryRow('anthropic')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '清空搜索与筛选' }))
    await waitFor(() => expect(queryRow('openai')).toBeTruthy())
    expect(searchBox().value).toBe('')
    expect(screen.queryByText('没有匹配的服务商')).toBeNull()
  })

  it('本来就一个服务商都没有: 空状态, 但没有「清空搜索与筛选」', async () => {
    modelsApiMocks.listProviders.mockResolvedValue([])
    render(<ModelsPage />)
    await screen.findByText('没有匹配的服务商')
    expect(screen.queryByRole('button', { name: '清空搜索与筛选' })).toBeNull()
  })

  it('展开的那一家被搜索词筛掉: 编辑卡不画; 清掉搜索词又回来', async () => {
    await renderPage()
    fireEvent.click(row('openai'))
    await waitFor(() => expect(screen.getByLabelText('API Key').id).toBe('apikey-openai'))

    fireEvent.change(searchBox(), { target: { value: 'anth' } })
    await waitFor(() => expect(screen.queryByLabelText('API Key')).toBeNull())

    fireEvent.change(searchBox(), { target: { value: '' } })
    await waitFor(() => expect(screen.getByLabelText('API Key').id).toBe('apikey-openai'))
  })

  it('列表还在加载: 只有骨架, 没有筛选条和空状态', async () => {
    modelsApiMocks.listProviders.mockReturnValue(new Promise(() => {}))
    render(<ModelsPage />)
    expect(screen.queryByRole('tablist', { name: '服务商筛选' })).toBeNull()
    expect(screen.queryByText('没有匹配的服务商')).toBeNull()
    expect(screen.queryByTestId(/^provider-row-/)).toBeNull()
  })
})

describe('ModelsPage — 紧凑布局 (ADR 0015)', () => {
  it('展开的服务商进全屏抽屉: 模型是堆叠的卡片, 页面里没有表格; 返回键关抽屉', async () => {
    layout.compact = true
    await renderPage()
    expect(screen.queryByTestId('provider-editor-sheet')).toBeNull()

    fireEvent.click(row('openai'))
    const sheet = await screen.findByTestId('provider-editor-sheet')
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    // 抽屉标题是服务商名; 里面是这一家的编辑卡
    expect(within(sheet).getByRole('heading', { name: 'OpenAI' })).toBeTruthy()
    expect(within(sheet).getByLabelText('API Key').id).toBe('apikey-openai')
    await waitFor(() => expect(within(sheet).getByText('GPT-5')).toBeTruthy())
    expect(sheet.querySelectorAll('li')).toHaveLength(1)
    expect(document.querySelector('table')).toBeNull()
    expect(within(sheet).getByRole('button', { name: '设为当前模型' })).toBeTruthy()

    fireEvent.click(within(sheet).getByTestId('sheet-back'))
    await waitFor(() => expect(screen.queryByTestId('provider-editor-sheet')).toBeNull())
    expect(row('openai').getAttribute('aria-expanded')).toBe('false')
  })

  it('抽屉在列表容器外面(列表的分隔线不会画到抽屉上); 展开的那一家被筛掉时抽屉收起', async () => {
    layout.compact = true
    await renderPage()
    fireEvent.click(row('openai'))
    const sheet = await screen.findByTestId('provider-editor-sheet')
    expect(row('openai').parentElement?.contains(sheet)).toBe(false)
    // 抽屉就地渲染在页面里(不是挂到 body 上): 与确认框在同一个层叠上下文里
    expect(document.body.contains(sheet)).toBe(true)
    expect(sheet.parentElement).not.toBe(document.body)

    fireEvent.change(searchBox(), { target: { value: 'anth' } })
    await waitFor(() => expect(screen.queryByTestId('provider-editor-sheet')).toBeNull())
  })

  it('桌面: 编辑卡贴在行下面, 模型是表格, 没有抽屉', async () => {
    layout.compact = false
    await renderPage()
    fireEvent.click(row('openai'))
    await waitFor(() => expect(document.querySelector('table')).toBeTruthy())
    expect(screen.queryByTestId('provider-editor-sheet')).toBeNull()
    // 编辑卡紧跟在那一行后面(同一个列表里)
    expect(row('openai').nextElementSibling).toBe(screen.getByLabelText('API Key').closest('.space-y-4'))
  })
})
