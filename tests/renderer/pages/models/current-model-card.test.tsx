// =============================================================
// CurrentModelCard — 模型页顶部的「当前模型」卡
// 数据只来自 dsh 的 agent-default-model(ai.getDshRoute)与目录(ai.listModels);
// 高质量 / 低成本双槽位不再出现在界面上(DefaultModelConfig 已删)。
// 契约:
//  ① 显示 服务商名 · 模型名 + 能力(上下文 / 最大输出 / 图片 / 价格);
//  ② 「默认思考档位」只列这个模型支持的档,不能关闭思考的模型没有「关」;
//     存的档这个模型没有时,下拉显示实际会发的那一档并说明;
//  ③ 改档位写 chat.thinkingLevel(与对话工具栏同一个键),并同步到对话的店;
//  ④ 「更换模型」写 dsh 的当前模型(ai.selectDshRoute),并同步到对话的店;
//     信封 success:false → 显示「保存失败」,当前模型不变;
//  ⑤ 没有 dsh 路由时回落到旧设置;什么都没有时如实说「还没有选」,不替教师挑。
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, ProviderInfo } from '@shared/types'

const mocks = vi.hoisted(() => ({
  getDshRoute: vi.fn(),
  selectDshRoute: vi.fn(),
  listModels: vi.fn(),
  listProviders: vi.fn(),
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
}))

const layout = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getAPI: () => ({
    ai: {
      getDshRoute: mocks.getDshRoute,
      selectDshRoute: mocks.selectDshRoute,
      listModels: mocks.listModels,
      listProviders: mocks.listProviders,
    },
    settings: { get: mocks.settingsGet, set: mocks.settingsSet },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { CurrentModelCard } from '../../../../src/renderer/pages/Models/components/CurrentModelCard'
import { selectCurrentModel } from '../../../../src/renderer/pages/Models/hooks/useCurrentModel'
import { useChatStore } from '../../../../src/renderer/stores/chat/store'

/**
 * dsh 当前模型的「真值」:getDshRoute 读它、selectDshRoute 写它。
 * 写入成功后卡片是重新读 dsh 才显示新模型的,所以替身必须真的会写。
 */
let route: { provider: string; model: string } | null = null

const PROVIDERS: ProviderInfo[] = [
  { id: 'minimax-cn', name: 'MiniMax（中国）', supportsOAuth: false, hasApiKey: true, modelCount: 1 },
  { id: 'zai-coding-cn', name: '智谱（中国）', supportsOAuth: false, hasApiKey: true, modelCount: 1 },
]

/** 不能关闭思考的模型(目录里 off 为 null):2026-12-07 那个 400 的主角 */
const MINIMAX: ModelInfo = {
  id: 'MiniMax-M3.1-Flash',
  name: 'MiniMax-M3.1-Flash',
  providerId: 'minimax-cn',
  api: 'anthropic-messages',
  contextWindow: 1_000_000,
  maxOutputTokens: 512_000,
  costPerInputToken: 0.1494 / 1_000_000,
  costPerOutputToken: 0.5976 / 1_000_000,
  costCacheRead: 0,
  costCacheWrite: 0,
  supportsReasoning: true,
  supportsImage: true,
  reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  baseUrl: '',
}
const GLM: ModelInfo = {
  ...MINIMAX,
  id: 'glm-5.3-flash',
  name: 'GLM-5.3-Flash',
  providerId: 'zai-coding-cn',
  contextWindow: 200_000,
  maxOutputTokens: 128_000,
  supportsImage: false,
  reasoningLevels: ['low', 'high', 'xhigh'],
}

function mount() {
  const utils = render(<CurrentModelCard providers={PROVIDERS} />)
  return { ...utils, text: () => utils.container.textContent ?? '' }
}

/** 等卡片把 dsh 路由、设置读完(标题行出现模型名);在目录里时再等目录到(能力行出现) */
async function settled(modelName: string, inCatalog = true) {
  await waitFor(() => expect(screen.getByText(modelName)).toBeTruthy())
  if (inCatalog) await waitFor(() => expect(screen.getByText('上下文')).toBeTruthy())
}

const thinkingSelect = () =>
  screen.getByLabelText('默认思考档位') as HTMLSelectElement
const thinkingOptions = () => [...thinkingSelect().options].map((o) => o.textContent)

beforeEach(() => {
  vi.clearAllMocks()
  route = { provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' }
  mocks.getDshRoute.mockImplementation(async () => route)
  mocks.selectDshRoute.mockImplementation(async (selection: { provider: string; model: string }) => {
    route = selection
    return selection
  })
  mocks.listProviders.mockResolvedValue(PROVIDERS)
  mocks.listModels.mockImplementation(async (providerId: string) =>
    providerId === 'minimax-cn' ? [MINIMAX] : providerId === 'zai-coding-cn' ? [GLM] : [],
  )
  mocks.settingsGet.mockResolvedValue({ models: {}, chat: { thinkingLevel: 'medium' } })
  mocks.settingsSet.mockResolvedValue({ success: true })
  useChatStore.setState({
    currentProvider: '',
    currentModel: '',
    thinkingLevel: 'off',
    _thinkingLevelPicked: false,
  } as never)
})

afterEach(() => {
  cleanup()
})

describe('CurrentModelCard — 显示', () => {
  it('服务商名 · 模型名 + 能力行(上下文 / 最大输出 / 图片 / 价格)', async () => {
    const { text } = mount()
    await settled('MiniMax-M3.1-Flash')
    expect(screen.getByText('MiniMax（中国）')).toBeTruthy()
    expect(text()).toContain('上下文')
    expect(text()).toContain('1.0M')
    expect(text()).toContain('最大输出')
    expect(text()).toContain('512K')
    expect(text()).toContain('支持图片')
    expect(text()).toContain('$0.15/M')
    expect(text()).toContain('$0.60/M')
    // 双槽位不再出现在界面上
    expect(text()).not.toContain('高质量模型')
    expect(text()).not.toContain('低成本模型')
    expect(text()).not.toContain('自定义模型 ID')
  })

  it('数据来自 dsh 的当前模型;不去读旧的双槽位来决定显示谁', async () => {
    mocks.settingsGet.mockResolvedValue({
      models: { defaultProvider: 'zai-coding-cn', highQualityModel: 'glm-5.3-flash' },
      chat: { thinkingLevel: 'medium' },
    })
    mount()
    await settled('MiniMax-M3.1-Flash')
    expect(mocks.getDshRoute).toHaveBeenCalled()
    expect(screen.queryByText('GLM-5.3-Flash')).toBeNull()
  })

  it('没有 dsh 路由时回落到旧设置里的模型', async () => {
    mocks.getDshRoute.mockResolvedValue(null)
    mocks.settingsGet.mockResolvedValue({
      models: { defaultProvider: 'zai-coding-cn', highQualityModel: 'glm-5.3-flash' },
      chat: {},
    })
    mount()
    await settled('GLM-5.3-Flash')
  })

  it('什么都没有:如实说「还没有选」,也不替教师挑一个写进 dsh', async () => {
    mocks.getDshRoute.mockResolvedValue(null)
    mocks.settingsGet.mockResolvedValue({ models: {}, chat: {} })
    mount()
    expect(await screen.findByText('还没有选当前模型')).toBeTruthy()
    // ModelSelector 挂载后自己去拉服务商与目录;等它跑完再断言没有自动写入
    await waitFor(() => expect(mocks.listProviders).toHaveBeenCalled())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(mocks.selectDshRoute).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /选择模型/ })).toBeTruthy()
  })

  it('目录里没有这个模型(自定义):档位按全部列出并说明', async () => {
    mocks.listModels.mockResolvedValue([])
    mount()
    await settled('MiniMax-M3.1-Flash', false)
    // 目录回来、确认没有这个模型之后才列出全部档位
    expect(await screen.findByText(/目录里没有这个模型/)).toBeTruthy()
    expect(thinkingOptions()).toEqual(['关', '最少', '低', '中', '高', '最高', '极限'])
  })
})

describe('CurrentModelCard — 默认思考档位', () => {
  it('只列这个模型支持的档:不能关闭思考的模型没有「关」', async () => {
    mount()
    await settled('MiniMax-M3.1-Flash')
    expect(thinkingOptions()).toEqual(['低', '中', '高', '最高', '极限'])
  })

  it('存的档这个模型没有(关):下拉显示实际会发的那一档,并说明原选的是什么', async () => {
    mocks.settingsGet.mockResolvedValue({ models: {}, chat: { thinkingLevel: 'off' } })
    mount()
    await settled('MiniMax-M3.1-Flash')
    expect(thinkingSelect().value).toBe('low')
    expect(screen.getByText('这个模型没有「关」这一档，实际按「低」发送。')).toBeTruthy()
  })

  it('改档位:写 chat.thinkingLevel,并同步到对话的店', async () => {
    mount()
    await settled('MiniMax-M3.1-Flash')
    expect(thinkingSelect().value).toBe('medium')
    fireEvent.change(thinkingSelect(), { target: { value: 'high' } })
    await waitFor(() => expect(mocks.settingsSet).toHaveBeenCalledWith('chat.thinkingLevel', 'high'))
    await waitFor(() => expect(useChatStore.getState().thinkingLevel).toBe('high'))
    expect(await screen.findByText('已保存')).toBeTruthy()
  })

  it('写入失败(success:false):显示「保存失败」,不说已保存', async () => {
    mocks.settingsSet.mockResolvedValue({ success: false, error: 'disk full' })
    mount()
    await settled('MiniMax-M3.1-Flash')
    fireEvent.change(thinkingSelect(), { target: { value: 'high' } })
    expect(await screen.findByText('保存失败')).toBeTruthy()
    expect(screen.queryByText('已保存')).toBeNull()
  })

  it('不推理的模型只有「关」一档', async () => {
    mocks.listModels.mockResolvedValue([{ ...MINIMAX, supportsReasoning: false, reasoningLevels: ['off'] }])
    mount()
    await settled('MiniMax-M3.1-Flash')
    expect(thinkingOptions()).toEqual(['关'])
  })
})

describe('CurrentModelCard — 更换模型', () => {
  /** 打开选择器 → 点左侧的服务商 → 点右侧的模型 */
  async function pick(providerName: string, modelName: string) {
    fireEvent.click(screen.getByRole('button', { name: /更换模型/ }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(providerName) }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(modelName) }))
  }

  it('写入 dsh 的当前模型,卡片与对话的店都跟着换', async () => {
    const { text } = mount()
    await settled('MiniMax-M3.1-Flash')
    await pick('智谱（中国）', 'GLM-5.3-Flash')
    await waitFor(() =>
      expect(mocks.selectDshRoute).toHaveBeenCalledWith({
        provider: 'zai-coding-cn',
        model: 'glm-5.3-flash',
      }),
    )
    await waitFor(() =>
      expect(useChatStore.getState()).toMatchObject({
        currentProvider: 'zai-coding-cn',
        currentModel: 'glm-5.3-flash',
      }),
    )
    // 卡片自己拉一次新服务商的目录,能力行等它回来
    await waitFor(() => expect(text()).toContain('200K'))
    expect(text()).toContain('GLM-5.3-Flash')
    expect(text()).not.toContain('支持图片')
    expect(await screen.findByText('已保存')).toBeTruthy()
  })

  it('别处把当前模型换了(服务商的模型表上「设为当前模型」) → 这张卡跟着换', async () => {
    const { text } = mount()
    await settled('MiniMax-M3.1-Flash')
    await act(async () => {
      await selectCurrentModel('zai-coding-cn', 'glm-5.3-flash')
    })
    await waitFor(() => expect(text()).toContain('GLM-5.3-Flash'))
    expect(text()).not.toContain('MiniMax-M3.1-Flash')
    expect(useChatStore.getState().currentModel).toBe('glm-5.3-flash')
  })

  it('selectDshRoute 回 success:false:显示「保存失败」,当前模型不变', async () => {
    mocks.selectDshRoute.mockResolvedValue({ success: false, error: 'profile read-only' })
    const { text } = mount()
    await settled('MiniMax-M3.1-Flash')
    await pick('智谱（中国）', 'GLM-5.3-Flash')
    await waitFor(() => expect(mocks.selectDshRoute).toHaveBeenCalled())
    expect(await screen.findByText('保存失败')).toBeTruthy()
    expect(screen.queryByText('已保存')).toBeNull()
    expect(useChatStore.getState().currentModel).toBe('')
    expect(text()).toContain('MiniMax-M3.1-Flash')
  })
})

// 紧凑布局(ADR 0015):手机上卡片是竖排的。这里只能钉住类名——真实排版靠端到端截图看过(12-07)
describe('CurrentModelCard — 紧凑布局', () => {
  beforeEach(() => {
    // 存的档这个模型没有(不能关闭思考)→ 卡片出那句「实际按哪一档发送」的提示
    mocks.settingsGet.mockResolvedValue({ models: {}, chat: { thinkingLevel: 'off' } })
  })

  it('手机上档位提示另起一行(留在下拉右边会被挤成一个字一行)', async () => {
    layout.compact = true
    try {
      mount()
      await settled('MiniMax-M3.1-Flash')
      const note = await screen.findByText(/这个模型没有/)
      expect(note.className.split(' ').sort()).toEqual(
        expect.arrayContaining(['basis-full', 'text-gray-500', 'text-xs']),
      )
      expect(note.className).not.toContain('flex-1')
    } finally {
      layout.compact = false
    }
  })

  it('桌面上提示与下拉同一行(占满剩余宽度)', async () => {
    layout.compact = false
    mount()
    await settled('MiniMax-M3.1-Flash')
    const note = await screen.findByText(/这个模型没有/)
    expect(note.className).toContain('flex-1')
    expect(note.className).not.toContain('basis-full')
  })
})
