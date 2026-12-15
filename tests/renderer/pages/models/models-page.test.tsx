// =============================================================
// ModelsPage — 「模型与对话」页(整页编排, 桌面 + 紧凑布局)
// 契约:
//  ① 分区顺序: 当前模型 → 批改作业模型 → 服务商 → 本地模型 → 高级。
//     服务商列表加载完之前只有服务商区是骨架——批改作业模型、本地模型、高级照常画
//     (2026-12-08: 加载卡住时整页只剩「当前模型」卡和几个灰块, 看着像功能少了);
//  ② 服务商列表加载超过 SLOW_LOAD_MS: 骨架上方给一句提示和「重试」;
//  ③ 服务商是一张列表: 已配置的排前面, 已隐藏的不在「全部」里;
//     一次只展开一张编辑卡, 点同一行收起;
//  ④ 「全部」里默认把未配置的折在折叠行后面(四十多家里通常只配了两三家);
//     搜索时、「未配置」页签下不折;
//  ⑤ 筛选条点「已隐藏」才列出隐藏的; 展开后编辑卡里给「取消隐藏」;
//  ⑥ 搜索 / 筛选筛空了 → 空状态里有「清空搜索与筛选」, 点了回到全部;
//     本来就没有服务商时同样是空状态, 但没有这个按钮;
//  ⑦ 紧凑布局 (ADR 0015): 展开的服务商进全屏抽屉 (role=dialog), 模型表改堆叠卡片,
//     页面里没有表格; 返回键关抽屉。桌面仍是贴在行下面的编辑卡 + 表格。
//  ⑧ (2026-12-15 首次启动) 清单没加载出来要像失败: 服务商区写明原因 + 「重试」,
//     不画「没有匹配的服务商」(真机: 解压完成前进模型页, 空清单一直不恢复);
//  ⑨ 还有没配置的服务商时, 「服务商」旁有「添加服务商」: 点了切到「未配置」页签、
//     清空搜索并聚焦搜索框; 一家都没配置时另给一句首次提示。折叠规则不变。
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
// 本地模型区自带 Ollama 那一套 IPC, 另有自己的用例; 整页用例只看它排在哪。
// 批改作业模型卡与「高级」画真的——它们排在哪、加没加载完都在, 正是这一页要看住的。
vi.mock('../../../../src/renderer/pages/Models/LocalModelsSection', () => ({
  LocalModelsSection: () => <div data-testid="local-models-section" />,
}))

import { toastMocks } from '../../helpers/mock-toast'
import { modelsApiMocks, resetModelsApiMocks, setDshRoute } from '../../helpers/models-api-mock'
import { ModelsPage } from '../../../../src/renderer/pages/Models/ModelsPage'
import { SLOW_LOAD_MS } from '../../../../src/renderer/pages/Models/hooks/useSlowLoading'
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

const GRADING_TITLE = '批改作业模型（AI 改卷）'

const row = (id: string) => screen.getByTestId(`provider-row-${id}`)
const queryRow = (id: string) => screen.queryByTestId(`provider-row-${id}`)
const searchBox = () => screen.getByPlaceholderText('搜索服务商…') as HTMLInputElement
const rowIds = () =>
  screen.getAllByTestId(/^provider-row-/).map((r) => r.getAttribute('data-testid'))
/** 页面上五个分区, 按画出来的先后 */
const sections = () =>
  [...document.querySelectorAll('[data-section]')].map((el) => el.getAttribute('data-section'))
const foldButton = () => screen.queryByRole('button', { name: /^未配置的服务商/ })
const openFold = () => fireEvent.click(screen.getByRole('button', { name: /^未配置的服务商/ }))
const slowNotice = () => screen.queryByText(/服务商列表加载了 \d+ 秒还没出来/)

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
  vi.useRealTimers()
})

describe('ModelsPage — 分区与加载', () => {
  it('桌面: 当前模型 → 批改作业模型 → 服务商 → 本地模型 → 高级; 批改作业模型卡画的是真的', async () => {
    await renderPage()

    expect(sections()).toEqual(['current', 'grading', 'providers', 'local', 'advanced'])
    const grading = document.querySelector('[data-section="grading"]')
    expect(grading).not.toBeNull()
    // 下拉第一项是「跟随当前模型」, 第二模型那一块也在
    expect(within(grading as HTMLElement).getAllByRole('option', { name: '跟随当前模型' }).length).toBeGreaterThan(0)
    expect(within(grading as HTMLElement).getByRole('heading', { name: '第二模型（双评批改用）' })).toBeTruthy()
    expect(within(grading as HTMLElement).getByRole('heading', { level: 2, name: GRADING_TITLE })).toBeTruthy()
    expect(screen.getByTestId('local-models-section')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^高级/ })).toBeTruthy()
  })

  it('手机: 分区顺序不变', async () => {
    layout.compact = true
    await renderPage()

    expect(sections()).toEqual(['current', 'grading', 'providers', 'local', 'advanced'])
  })

  it('服务商列表还在加载: 批改作业模型、本地模型、高级照常画, 只有服务商区是骨架', async () => {
    // 批改模型单独配了服务商:列表还没回来,这张卡要写「加载模型中」,不能闪「暂无视觉模型」
    modelsApiMocks.settingsGet.mockResolvedValue({
      models: {},
      chat: {},
      grading: { provider: 'openai', model: '' },
    })
    modelsApiMocks.listProviders.mockReturnValue(new Promise(() => {}))
    render(<ModelsPage />)

    expect(screen.getByRole('heading', { level: 2, name: GRADING_TITLE })).toBeTruthy()
    expect(screen.getByTestId('local-models-section')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^高级/ })).toBeTruthy()
    expect(screen.queryByRole('tablist', { name: '服务商筛选' })).toBeNull()
    expect(screen.queryByText('没有匹配的服务商')).toBeNull()
    expect(screen.queryByTestId(/^provider-row-/)).toBeNull()
    expect(slowNotice()).toBeNull()
    await screen.findByText('加载模型中...')
    expect(screen.queryByText('该服务商暂无已知视觉模型')).toBeNull()
  })

  it('服务商列表加载超过 10 秒: 骨架上方出提示和「重试」; 重试再拉一次, 出来了提示就撤', async () => {
    // 「10 秒」是定下来的数:下面的用例拿常量推进时钟,这里把常量本身钉住
    expect(SLOW_LOAD_MS).toBe(10_000)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let release: (value: ProviderInfo[]) => void = () => {}
    modelsApiMocks.listProviders.mockImplementation(
      () => new Promise<ProviderInfo[]>((resolve) => {
        release = resolve
      }),
    )
    render(<ModelsPage />)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_LOAD_MS - 1000)
    })
    expect(slowNotice()).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(slowNotice()).not.toBeNull()
    expect(slowNotice()?.closest('[role="status"]')).not.toBeNull()
    // 加载卡住的这段时间里, 别的分区都在
    expect(sections()).toEqual(['current', 'grading', 'providers', 'local', 'advanced'])

    // 页面上另有「更换模型」下拉自己也拉服务商列表,所以数「多了几次」而不是数总数
    const callsBeforeRetry = modelsApiMocks.listProviders.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(modelsApiMocks.listProviders.mock.calls.length).toBe(callsBeforeRetry + 1)

    await act(async () => {
      release(FIXTURE)
    })
    await waitFor(() => expect(queryRow('openai')).toBeTruthy())
    expect(slowNotice()).toBeNull()
  })

  it('上一轮加载出过提示: 下一轮从头计时, 不能一上来就提示', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let mode: 'reject' | 'hang' = 'reject'
    modelsApiMocks.listProviders.mockImplementation(() =>
      mode === 'hang' ? new Promise(() => {}) : Promise.reject(new Error('boom')),
    )
    render(<ModelsPage />)
    // 第一次加载很快失败:服务商区写明原因(不再是「没有匹配的服务商」), 之后的每次重试都会重新置「加载中」
    await screen.findByText('服务商清单没加载出来：boom')

    mode = 'hang'
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_LOAD_MS)
    })
    expect(slowNotice()).not.toBeNull()

    mode = 'reject'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试' }))
    })
    expect(slowNotice()).toBeNull()

    mode = 'hang'
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    })
    expect(slowNotice()).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_LOAD_MS - 1000)
    })
    expect(slowNotice()).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(slowNotice()).not.toBeNull()
  })
})

describe('ModelsPage — 服务商列表(桌面)', () => {
  it('一张列表: 已配置的排前面, 已隐藏的不在「全部」里; 当前模型那一家有标记', async () => {
    setDshRoute({ provider: 'anthropic', model: 'claude-x' })
    await renderPage()

    // 「全部」里默认只列已配置的, 未配置的折在折叠行后面
    expect(rowIds()).toEqual(['provider-row-openai'])
    expect(foldButton()?.textContent).toContain('未配置的服务商 (1)')
    expect(queryRow('hidden-one')).toBeNull()
    openFold()
    expect(rowIds()).toEqual(['provider-row-openai', 'provider-row-anthropic'])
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
    openFold()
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
    openFold()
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
    // 这一页签下没有「未配置的」可折
    expect(foldButton()).toBeNull()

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
    // 搜索的时候不折, 也没有折叠行
    expect(foldButton()).toBeNull()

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
    // 没有可折的, 也就没有折叠行
    expect(foldButton()).toBeNull()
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
})

describe('ModelsPage — 「全部」里默认把未配置的折起来', () => {
  it('折叠行点开才列全, 再点收起; 折叠行自己带 aria-expanded', async () => {
    await renderPage()
    expect(foldButton()?.getAttribute('aria-expanded')).toBe('false')
    expect(queryRow('anthropic')).toBeNull()

    openFold()
    expect(foldButton()?.getAttribute('aria-expanded')).toBe('true')
    expect(rowIds()).toEqual(['provider-row-openai', 'provider-row-anthropic'])

    openFold()
    expect(foldButton()?.getAttribute('aria-expanded')).toBe('false')
    expect(rowIds()).toEqual(['provider-row-openai'])
  })

  it('「未配置」页签下不折: 点开一家再切回「全部」, 这一行和它的编辑卡还在', async () => {
    await renderPage()
    fireEvent.click(screen.getByRole('tab', { name: '未配置 (1)' }))
    expect(rowIds()).toEqual(['provider-row-anthropic'])
    expect(foldButton()).toBeNull()

    fireEvent.click(row('anthropic'))
    await waitFor(() => expect(screen.getByLabelText('API Key').id).toBe('apikey-anthropic'))

    fireEvent.click(screen.getByRole('tab', { name: '全部 (2)' }))
    // 展开着的那一家落在折起的部分里: 这一次不折
    expect(rowIds()).toEqual(['provider-row-openai', 'provider-row-anthropic'])
    expect(screen.getByLabelText('API Key').id).toBe('apikey-anthropic')
    expect(foldButton()).toBeNull()

    // 收起编辑卡 → 又折回去
    fireEvent.click(row('anthropic'))
    await waitFor(() => expect(screen.queryByLabelText('API Key')).toBeNull())
    expect(rowIds()).toEqual(['provider-row-openai'])
    expect(foldButton()).not.toBeNull()
  })

  it('展开着一家未配置的: 列表不折、折叠行也不画(不替用户收起编辑卡); 折叠行的位置在已配置的行后面', async () => {
    await renderPage()
    // 折着的时候折叠行紧跟在已配置的行后面
    expect(row('openai').nextElementSibling).toBe(foldButton())
    openFold()
    expect(row('openai').nextElementSibling).toBe(foldButton())
    expect(row('openai').nextElementSibling?.nextElementSibling).toBe(row('anthropic'))

    fireEvent.click(row('anthropic'))
    await waitFor(() => expect(screen.getByLabelText('API Key').id).toBe('apikey-anthropic'))
    // 编辑着未配置的那一家:折叠行不出现,点不到「收起」,编辑卡不会莫名消失
    expect(foldButton()).toBeNull()
    expect(rowIds()).toEqual(['provider-row-openai', 'provider-row-anthropic'])
    expect(row('anthropic').nextElementSibling).toBe(
      screen.getByLabelText('API Key').closest('.space-y-4'),
    )

    // 收起编辑卡:列表还是点开的样子(是使用者自己点开的),折叠行回来
    fireEvent.click(row('anthropic'))
    await waitFor(() => expect(screen.queryByLabelText('API Key')).toBeNull())
    expect(rowIds()).toEqual(['provider-row-openai', 'provider-row-anthropic'])
    expect(foldButton()?.getAttribute('aria-expanded')).toBe('true')

    openFold()
    expect(rowIds()).toEqual(['provider-row-openai'])
    expect(foldButton()?.getAttribute('aria-expanded')).toBe('false')
  })

  it('搜索的时候不折; 清掉搜索词又折回去', async () => {
    await renderPage()
    fireEvent.change(searchBox(), { target: { value: 'anth' } })
    await waitFor(() => expect(queryRow('openai')).toBeNull())
    expect(row('anthropic')).toBeTruthy()
    expect(foldButton()).toBeNull()

    fireEvent.change(searchBox(), { target: { value: '' } })
    await waitFor(() => expect(queryRow('anthropic')).toBeNull())
    expect(rowIds()).toEqual(['provider-row-openai'])
    expect(foldButton()).not.toBeNull()
  })

  it('一家已配置都没有: 折叠行照出, 不算空状态', async () => {
    modelsApiMocks.listProviders.mockResolvedValue([FIXTURE[1]])
    render(<ModelsPage />)

    await waitFor(() => expect(foldButton()).not.toBeNull())
    expect(foldButton()?.textContent).toContain('未配置的服务商 (1)')
    expect(screen.queryByText('没有匹配的服务商')).toBeNull()
    expect(screen.queryByRole('button', { name: '清空搜索与筛选' })).toBeNull()
    expect(screen.queryAllByTestId(/^provider-row-/)).toHaveLength(0)
  })

  it('全都配置过了: 没有折叠行', async () => {
    modelsApiMocks.listProviders.mockResolvedValue([
      providerInfo({ ...FIXTURE[0] }),
      providerInfo({ ...FIXTURE[1], hasApiKey: true }),
    ])
    render(<ModelsPage />)

    await waitFor(() => expect(queryRow('anthropic')).toBeTruthy())
    expect(foldButton()).toBeNull()
    expect(rowIds()).toEqual(['provider-row-openai', 'provider-row-anthropic'])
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

  // 折叠行的高矮 jsdom 量不出来,只能钉类名;真实窗口里量过(见 QUALITY_LOOP batch 284)
  it('折叠行: 手机上带 40px 的最小高度, 桌面上不带', async () => {
    layout.compact = true
    await renderPage()
    expect(foldButton()?.className).toMatch(/\bmin-h-10\b/)

    cleanup()
    layout.compact = false
    await renderPage()
    expect(foldButton()?.className ?? '').not.toMatch(/\bmin-h-10\b/)
  })
})

// ---- 2026-12-15 全新安装首次启动 ----
// 真机(214, beta.34): 启动第 5.3 秒进模型页, 服务商区「全部 (0) … 没有匹配的服务商」;
// 第 9.3 秒运行组件解压完, 页面静置 45 秒也不恢复, 点「刷新」才出 42 家。
describe('ModelsPage — 首次启动: 失败要像失败, 添加要有入口', () => {
  const providersSection = () => document.querySelector('[data-section="providers"]') as HTMLElement
  const emptyState = () => screen.queryByText('没有匹配的服务商')
  const addProviderButton = () => screen.queryByRole('button', { name: '添加服务商' })
  const firstRunHint = () => screen.queryByText(/还没有配置服务商/)
  const RUNTIME_ERROR = '模型运行组件没有准备好：组件压缩包校验失败，请重新安装应用'

  it('清单没加载出来(失败信封): 服务商区写明原因并给「重试」, 不画「没有匹配的服务商」', async () => {
    modelsApiMocks.listProviders.mockResolvedValue({ success: false, error: RUNTIME_ERROR })
    render(<ModelsPage />)

    expect(await screen.findByText(`服务商清单没加载出来：${RUNTIME_ERROR}`)).toBeTruthy()
    expect(emptyState()).toBeNull()
    expect(screen.queryByTestId(/^provider-row-/)).toBeNull()
    expect(screen.queryByRole('tablist', { name: '服务商筛选' })).toBeNull()
    // 别的分区不受影响
    expect(sections()).toEqual(['current', 'grading', 'providers', 'local', 'advanced'])
    expect(screen.getByRole('heading', { level: 2, name: GRADING_TITLE })).toBeTruthy()
    expect(screen.getByTestId('local-models-section')).toBeTruthy()
    // 错误状态在服务商区里, 带重试
    expect(within(providersSection()).getByRole('button', { name: '重试' })).toBeTruthy()
  })

  it('点「重试」重新拉清单; 拉到了列表就出来, 错误提示撤掉', async () => {
    // 页面上「更换模型」下拉自己也拉清单,所以不用「只失败一次」的桩,按开关切
    let failing = true
    modelsApiMocks.listProviders.mockImplementation(() =>
      failing
        ? Promise.resolve({ success: false, error: RUNTIME_ERROR })
        : Promise.resolve([providerInfo({ id: 'deepseek', name: 'DeepSeek', hasApiKey: true, modelCount: 3 })]),
    )
    render(<ModelsPage />)
    await screen.findByText(`服务商清单没加载出来：${RUNTIME_ERROR}`)
    const calls = modelsApiMocks.listProviders.mock.calls.length

    failing = false
    fireEvent.click(within(providersSection()).getByRole('button', { name: '重试' }))
    expect(modelsApiMocks.listProviders.mock.calls.length).toBeGreaterThan(calls)
    await waitFor(() => expect(queryRow('deepseek')).toBeTruthy())
    expect(screen.queryByText(/服务商清单没加载出来/)).toBeNull()
  })

  it('一家都没配置: 「服务商」旁有「添加服务商」和一句首次提示; 折叠行照出, 不算空状态', async () => {
    modelsApiMocks.listProviders.mockResolvedValue([
      providerInfo({ id: 'anthropic', name: 'Anthropic', modelCount: 1 }),
    ])
    render(<ModelsPage />)
    await screen.findByRole('button', { name: /^未配置的服务商 \(1\)/ })

    expect(addProviderButton()).not.toBeNull()
    expect(firstRunHint()).not.toBeNull()
    expect(emptyState()).toBeNull()
    expect(screen.queryByTestId(/^provider-row-/)).toBeNull()
  })

  it('点「添加服务商」: 切到「未配置」页签、搜索词清掉并拿焦点、没配置的不再折', async () => {
    modelsApiMocks.listProviders.mockResolvedValue([
      ...FIXTURE,
      providerInfo({ id: 'deepseek', name: 'DeepSeek', modelCount: 3 }),
    ])
    await renderPage()
    // 先打一个搜不到东西的搜索词, 再点「添加服务商」
    fireEvent.change(searchBox(), { target: { value: 'zzz-no-match' } })
    await waitFor(() => expect(emptyState()).toBeTruthy())

    fireEvent.click(addProviderButton() as HTMLElement)
    const unconfiguredTab = within(providersSection()).getByRole('tab', { name: '未配置 (2)' })
    expect(unconfiguredTab.getAttribute('aria-selected')).toBe('true')
    expect(searchBox().value).toBe('')
    expect(document.activeElement).toBe(searchBox())
    await waitFor(() => expect(rowIds()).toEqual(['provider-row-anthropic', 'provider-row-deepseek']))
    expect(foldButton()).toBeNull()
    expect(emptyState()).toBeNull()
  })

  it('已有服务商配置过: 不再给首次提示, 「添加服务商」照旧在(还能再加一家)', async () => {
    await renderPage()
    expect(firstRunHint()).toBeNull()
    expect(addProviderButton()).not.toBeNull()
  })

  it('全都配置过(没有可添加的): 不画「添加服务商」', async () => {
    modelsApiMocks.listProviders.mockResolvedValue([
      providerInfo({ id: 'openai', name: 'OpenAI', hasApiKey: true, modelCount: 1 }),
    ])
    render(<ModelsPage />)
    await waitFor(() => expect(queryRow('openai')).toBeTruthy())
    expect(addProviderButton()).toBeNull()
  })

  it('已隐藏的不算「可添加」: 只剩已配置的和已隐藏的时不画', async () => {
    modelsApiMocks.listProviders.mockResolvedValue([
      providerInfo({ id: 'openai', name: 'OpenAI', hasApiKey: true, modelCount: 1 }),
      providerInfo({ id: 'anthropic', name: 'Anthropic', hidden: true }),
    ])
    render(<ModelsPage />)
    await waitFor(() => expect(queryRow('openai')).toBeTruthy())
    expect(addProviderButton()).toBeNull()
  })

  // 高矮 jsdom 量不出来, 只能钉类名; 真实窗口里量过(390 / 820 宽, 见调研文档)
  it('手机: 「添加服务商」「重试」带 40px 的最小高度(只钉类名)', async () => {
    layout.compact = true
    modelsApiMocks.listProviders.mockResolvedValue([
      providerInfo({ id: 'anthropic', name: 'Anthropic', modelCount: 1 }),
    ])
    render(<ModelsPage />)
    await screen.findByRole('button', { name: /^未配置的服务商 \(1\)/ })
    expect(addProviderButton()?.className).toMatch(/\bmin-h-10\b/)

    cleanup()
    modelsApiMocks.listProviders.mockResolvedValue({ success: false, error: RUNTIME_ERROR })
    render(<ModelsPage />)
    const retry = (await screen.findByText(`服务商清单没加载出来：${RUNTIME_ERROR}`)).closest(
      '[role="alert"]',
    )
    expect(retry).not.toBeNull()
    expect(within(retry as HTMLElement).getByRole('button', { name: '重试' }).className).toMatch(/\bmin-h-10\b/)
  })
})
