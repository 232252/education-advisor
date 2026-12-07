// =============================================================
// 服务商列表的零件: ProviderRow / ProviderFilterBar / ModelTable
// 契约:
//  ① ProviderRow: 整行是一个按钮, aria-expanded 跟着展开状态;
//     已配置 / 当前模型 / 含免费模型 / 已隐藏 各有自己的标记;
//  ② ProviderFilterBar: 四个筛选页签带数字, 点谁报谁, 选中的挂 aria-selected;
//  ③ ModelTable: 每个模型都能「设为当前模型」—— 写 dsh 的当前模型(ai.selectDshRoute)、
//     同步进对话的店; 成功后这一行挂「当前模型」标记、不再给按钮;
//     信封 success:false 或抛错 → 报错、不挂标记、对话的店不动;
//  ④ 思考档位列: 只列这个模型支持的档(不含「关」); 不推理的写明; 没有档位表的写 —;
//  ⑤ 目录里的模型没有编辑 / 删除; 自定义模型才有。
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, ProviderInfo } from '@shared/types'

vi.mock('../../../../src/renderer/lib/ipc-client', async () =>
  (await import('../../helpers/models-api-mock')).mockIpcClient,
)
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { toastMocks } from '../../helpers/mock-toast'
import { modelsApiMocks, resetModelsApiMocks, setDshRoute } from '../../helpers/models-api-mock'
import { ModelTable } from '../../../../src/renderer/pages/Models/components/ModelTable'
import { ProviderFilterBar } from '../../../../src/renderer/pages/Models/components/ProviderFilterBar'
import { ProviderRow } from '../../../../src/renderer/pages/Models/components/ProviderRow'
import { selectCurrentModel } from '../../../../src/renderer/pages/Models/hooks/useCurrentModel'
import { useChatStore } from '../../../../src/renderer/stores/chat/store'

const PROVIDER: ProviderInfo = {
  id: 'minimax-cn',
  name: 'MiniMax（中国）',
  supportsOAuth: false,
  hasApiKey: true,
  modelCount: 2,
}

/** 不能关闭思考的模型(目录里 off 为 null): 2026-12-07 那个 400 的主角 */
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
/** 可以关闭思考的模型: 档位表里有「关」, 列里不列它 */
const CLOSABLE: ModelInfo = {
  ...MINIMAX,
  id: 'closable-1',
  name: 'Closable',
  reasoningLevels: ['off', 'low', 'high'],
  supportsImage: false,
}
/** 不推理的模型: 目录里档位表只有「关」 */
const PLAIN: ModelInfo = {
  ...MINIMAX,
  id: 'plain-1',
  name: 'Plain',
  supportsReasoning: false,
  reasoningLevels: ['off'],
}
/** 自定义模型: 没有档位表,无从判断支持哪几档 */
const CUSTOM: ModelInfo = {
  ...MINIMAX,
  id: 'my-model',
  name: 'My Model',
  reasoningLevels: undefined,
  isCustom: true,
}

beforeEach(() => {
  resetModelsApiMocks()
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

function mountRow(overrides: Partial<ProviderInfo> = {}, props: Partial<Parameters<typeof ProviderRow>[0]> = {}) {
  const provider: ProviderInfo = { ...PROVIDER, ...overrides }
  const onExpand = vi.fn()
  render(<ProviderRow provider={provider} expanded={false} onExpand={onExpand} {...props} />)
  return { row: screen.getByTestId(`provider-row-${provider.id}`), onExpand }
}

describe('ProviderRow — 一行一家', () => {
  it('整行是一个按钮: 点了报这家服务商的 id; aria-expanded 跟着展开状态', () => {
    const { row, onExpand } = mountRow()
    expect(row.tagName).toBe('BUTTON')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.textContent).toContain('MiniMax（中国）')
    expect(row.textContent).toContain('minimax-cn')
    expect(row.textContent).toContain('2 个模型')
    fireEvent.click(row)
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(onExpand).toHaveBeenCalledWith('minimax-cn')

    cleanup()
    mountRow({}, { expanded: true })
    expect(screen.getByTestId('provider-row-minimax-cn').getAttribute('aria-expanded')).toBe('true')
  })

  it('标记: 已配置 / 当前模型 / 含免费模型 / 已隐藏, 是什么挂什么', () => {
    const { row } = mountRow({ hasFreeModels: true }, { isCurrentProvider: true })
    expect(row.textContent).toContain('已配置')
    expect(row.textContent).toContain('当前模型')
    expect(row.textContent).toContain('含免费模型')
    expect(row.textContent).not.toContain('已隐藏')

    cleanup()
    const plain = mountRow({ id: 'other', name: 'Other', hasApiKey: false, hidden: true }).row
    expect(plain.textContent).not.toContain('已配置')
    expect(plain.textContent).not.toContain('当前模型')
    expect(plain.textContent).not.toContain('含免费模型')
    expect(plain.textContent).toContain('已隐藏')
  })
})

describe('ProviderFilterBar — 筛选条', () => {
  const counts = { all: 40, configured: 1, unconfigured: 39, hidden: 2 }

  it('四个页签各带数字; 选中的挂 aria-selected; 点谁报谁', () => {
    const onChange = vi.fn()
    render(<ProviderFilterBar counts={counts} filter="configured" onChange={onChange} />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      '全部 (40)',
      '已配置 (1)',
      '未配置 (39)',
      '已隐藏 (2)',
    ])
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'false',
      'false',
    ])
    expect(screen.getByRole('tablist', { name: '服务商筛选' })).toBeTruthy()

    fireEvent.click(tabs[3])
    expect(onChange).toHaveBeenCalledWith('hidden')
    fireEvent.click(tabs[0])
    expect(onChange).toHaveBeenCalledWith('all')
  })
})

describe('ModelTable — 设为当前模型', () => {
  const setCurrentButtons = () => screen.queryAllByRole('button', { name: '设为当前模型' })

  it('点「设为当前模型」: 写 dsh 的当前模型、同步进对话的店, 这一行改挂「当前模型」', async () => {
    setDshRoute({ provider: 'zai-coding-cn', model: 'glm-5.3-flash' })
    render(<ModelTable provider={PROVIDER} models={[MINIMAX, CLOSABLE]} modelsLoading={false} />)
    await waitFor(() => expect(setCurrentButtons()).toHaveLength(2))
    expect(screen.queryByText('当前模型')).toBeNull()

    const row = screen.getAllByText('MiniMax-M3.1-Flash')[0].closest('tr') as HTMLTableRowElement
    fireEvent.click(within(row).getByRole('button', { name: '设为当前模型' }))

    await waitFor(() =>
      expect(modelsApiMocks.selectDshRoute).toHaveBeenCalledWith({
        provider: 'minimax-cn',
        model: 'MiniMax-M3.1-Flash',
      }),
    )
    // 界面是重新读 dsh 才换标记的 —— 替身真的写了,所以这一行跟着变
    await waitFor(() => expect(within(row).getByText('当前模型')).toBeTruthy())
    expect(setCurrentButtons()).toHaveLength(1)
    expect(useChatStore.getState().currentProvider).toBe('minimax-cn')
    expect(useChatStore.getState().currentModel).toBe('MiniMax-M3.1-Flash')
    expect(toastMocks.success).toHaveBeenCalledTimes(1)
    expect(toastMocks.success.mock.calls[0][0]).toContain('MiniMax-M3.1-Flash')
  })

  it('主进程折成 success:false 信封: 报错、不挂标记、对话的店不动', async () => {
    setDshRoute({ provider: 'zai-coding-cn', model: 'glm-5.3-flash' })
    modelsApiMocks.selectDshRoute.mockResolvedValue({
      success: false,
      error: 'no adapter registered: provider minimax-cn',
    })
    render(<ModelTable provider={PROVIDER} models={[MINIMAX]} modelsLoading={false} />)
    fireEvent.click(screen.getByRole('button', { name: '设为当前模型' }))

    await waitFor(() => expect(toastMocks.error).toHaveBeenCalledTimes(1))
    expect(toastMocks.error.mock.calls[0][0]).toContain('no adapter registered')
    expect(toastMocks.success).not.toHaveBeenCalled()
    // 报错之后这条路径上不再有状态更新: 不挂标记、对话的店不动
    expect(screen.queryByText('当前模型')).toBeNull()
    expect(setCurrentButtons()).toHaveLength(1)
    expect(useChatStore.getState().currentModel).toBe('')
  })

  it('selectDshRoute 抛错: 同样报错、不挂标记', async () => {
    modelsApiMocks.selectDshRoute.mockRejectedValue(new Error('profile write failed'))
    render(<ModelTable provider={PROVIDER} models={[MINIMAX]} modelsLoading={false} />)
    fireEvent.click(screen.getByRole('button', { name: '设为当前模型' }))

    await waitFor(() => expect(toastMocks.error).toHaveBeenCalledTimes(1))
    expect(toastMocks.error.mock.calls[0][0]).toContain('profile write failed')
    expect(screen.queryByText('当前模型')).toBeNull()
  })

  it('别处把当前模型换了(当前模型卡的「更换模型」)→ 表里的标记跟着换', async () => {
    setDshRoute({ provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' })
    render(<ModelTable provider={PROVIDER} models={[MINIMAX, CLOSABLE]} modelsLoading={false} />)
    await waitFor(() => expect(screen.getByText('当前模型').closest('tr')?.textContent).toContain('MiniMax-M3.1-Flash'))

    await act(async () => {
      await selectCurrentModel('minimax-cn', 'closable-1')
    })

    await waitFor(() =>
      expect(screen.getByText('当前模型').closest('tr')?.textContent).toContain('Closable'),
    )
    expect(setCurrentButtons()).toHaveLength(1)
  })
})

describe('ModelTable — 思考档位列与操作列', () => {
  function mountTable(extra: Partial<Parameters<typeof ModelTable>[0]> = {}) {
    render(
      <ModelTable
        provider={PROVIDER}
        models={[MINIMAX, CLOSABLE, PLAIN, CUSTOM]}
        modelsLoading={false}
        {...extra}
      />,
    )
    const header = Array.from(document.querySelectorAll('thead th')).map((th) => th.textContent)
    const rows = Array.from(document.querySelectorAll('tbody tr')) as HTMLTableRowElement[]
    const rowOf = (name: string) => {
      const cell = screen.getByText(name)
      return (cell.closest('tr') ?? cell.closest('li')) as HTMLTableRowElement | HTMLLIElement
    }
    return { header, rows, rowOf }
  }

  it('表头多了「思考档位」「当前」两列; 档位只列这个模型支持的(不含「关」)', () => {
    const { header, rows } = mountTable()
    expect(header).toContain('思考档位')
    expect(header).toContain('当前')
    expect(header).toContain('模型')
    // 第二列: 不含「关」, 不推理的写明, 没有档位表的写 —
    expect(rows.map((row) => row.cells[1].textContent)).toEqual([
      '低 / 中 / 高 / 最高 / 极限',
      '低 / 高',
      '不推理',
      '—',
    ])
  })

  it('目录里的模型没有编辑 / 删除; 自定义模型才有', () => {
    const onUpdateCustomModel = vi.fn()
    const onDeleteCustomModel = vi.fn()
    const { rowOf } = mountTable({ onUpdateCustomModel, onDeleteCustomModel })
    const catalogRow = rowOf('Closable')
    expect(within(catalogRow).queryByTitle('编辑属性')).toBeNull()
    expect(within(catalogRow).queryByTitle('删除')).toBeNull()
    const customRow = rowOf('My Model')
    expect(within(customRow).getByTitle('编辑属性')).toBeTruthy()
    expect(within(customRow).getByTitle('删除')).toBeTruthy()
    fireEvent.click(within(customRow).getByTitle('删除'))
    expect(onDeleteCustomModel).toHaveBeenCalledWith('minimax-cn', 'my-model')
  })

  it('紧凑布局: 一行一张卡片, 没有表格; 卡片里同样有档位与「设为当前模型」', () => {
    render(<ModelTable provider={PROVIDER} models={[MINIMAX, PLAIN]} modelsLoading={false} compact />)
    expect(document.querySelector('table')).toBeNull()
    const cards = document.querySelectorAll('li')
    expect(cards).toHaveLength(2)
    expect(cards[0].textContent).toContain('MiniMax-M3.1-Flash')
    expect(cards[0].textContent).toContain('思考档位')
    expect(cards[0].textContent).toContain('低 / 中 / 高 / 最高 / 极限')
    expect(cards[1].textContent).toContain('不推理')
    expect(setCurrentButtonCount()).toBe(2)
  })

  it('加载中 / 没有模型', () => {
    const first = render(<ModelTable provider={PROVIDER} models={[]} modelsLoading />)
    expect(first.getByText('加载模型中...')).toBeTruthy()
    expect(document.querySelector('table')).toBeNull()
    first.unmount()
    render(<ModelTable provider={PROVIDER} models={[]} modelsLoading={false} />)
    expect(screen.getByText('暂无模型')).toBeTruthy()
  })

  it('官方目录里已有的服务商上：添加自定义模型的地方写明「对话里暂时用不了」', () => {
    render(
      <ModelTable
        provider={PROVIDER}
        models={[MINIMAX, CUSTOM]}
        modelsLoading={false}
        onAddCustomModel={vi.fn()}
      />,
    )
    expect(
      screen.getByText('在官方目录里已有的服务商上添加的自定义模型，对话里暂时用不了。'),
    ).toBeTruthy()
  })

  it('只有自定义模型的服务商（自建网关）上没有这句提示', () => {
    render(
      <ModelTable
        provider={{ ...PROVIDER, id: 'my-gateway', name: 'My Gateway' }}
        models={[CUSTOM]}
        modelsLoading={false}
        onAddCustomModel={vi.fn()}
      />,
    )
    expect(screen.queryByText(/对话里暂时用不了/)).toBeNull()
  })
})

function setCurrentButtonCount(): number {
  return screen.queryAllByRole('button', { name: '设为当前模型' }).length
}
