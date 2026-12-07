// =============================================================
// AgentRuntimeConfig — 默认折叠的「高级」:dsh 路由映射的逃生口
// 运行时固定为 DeepSeek Harness。写 settings.models.dshRoutes。
// 旧的 models.agentRuntime=pi 在打开本页时改回 dsh——这一步在挂载时就做,不用展开。
// 契约: 默认折叠,路由映射的输入框不渲染;点「高级」才展开;折叠不影响迁移逻辑。
// 约定同 tests/renderer/pages/settings/*: mock ipc-client + toastStore,
// 使用真实 i18n(默认 zh 字典),断言取字典文案。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

const settingsGet = vi.fn()
const settingsSet = vi.fn()

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    settings: {
      get: (...args: unknown[]) => settingsGet(...args),
      set: (...args: unknown[]) => settingsSet(...args),
    },
  }),
}))

import { AgentRuntimeConfig } from '../../../../src/renderer/pages/Models/components/AgentRuntimeConfig'

/** 已存 dsh 配置: 运行时 = dsh + 两条路由映射 */
const DSH_SETTINGS = {
  models: { agentRuntime: 'dsh', dshRoutes: { deepseek: 'ds-chat', openai: 'gpt-route' } },
}

/** 挂载;默认折叠,展开「高级」后等路由映射的输入框出现 */
async function mount(settings: unknown, expand = true) {
  settingsGet.mockResolvedValue(settings)
  const utils = render(<AgentRuntimeConfig />)
  if (!expand) return utils
  fireEvent.click(await screen.findByRole('button', { name: /高级/ }))
  return utils
}

/** 已存的映射是设置读回来后才填进输入框的:等它就位再操作 */
const routeInput = (value: string) => screen.findByDisplayValue(value)

beforeEach(() => {
  settingsGet.mockReset()
  settingsSet.mockReset()
  settingsSet.mockResolvedValue({ success: true })
})

afterEach(() => {
  cleanup()
})

describe('AgentRuntimeConfig(折叠的「高级」)', () => {
  it('默认折叠:没有路由映射的输入框,也没有「高级」里的说明', async () => {
    await mount(DSH_SETTINGS, false)
    await waitFor(() => expect(settingsGet).toHaveBeenCalled())
    expect(screen.queryByPlaceholderText('provider id')).toBeNull()
    expect(screen.queryByText('DeepSeek Harness')).toBeNull()
    // 折叠着也照常读到已存的映射:标题上带着有几条
    expect(await screen.findByText(/2 条映射/)).toBeTruthy()
  })

  it('点「高级」展开,再点收起', async () => {
    await mount(DSH_SETTINGS, false)
    fireEvent.click(await screen.findByRole('button', { name: /高级/ }))
    expect(await screen.findByText('DeepSeek Harness')).toBeTruthy()
    expect(await routeInput('ds-chat')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /高级/ }))
    expect(screen.queryByText('DeepSeek Harness')).toBeNull()
  })

  it('没有映射时标题上写「暂无映射」', async () => {
    await mount({ models: {} }, false)
    expect(await screen.findByText(/暂无映射/)).toBeTruthy()
    expect(settingsSet).not.toHaveBeenCalled()
  })
})

describe('AgentRuntimeConfig — 展开后的路由映射', () => {
  it('回显已存路由映射，没有切回 pi 的下拉', async () => {
    await mount(DSH_SETTINGS)
    // 标题先出、已存的映射是设置读回来后才填进输入框的:等输入框的值,别同步读(batch218)
    expect(await routeInput('ds-chat')).toBeTruthy()
    expect(await routeInput('gpt-route')).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('旧 settings.json 无 agentRuntime 键时仍显示路由映射', async () => {
    await mount({ models: {} })
    expect(await screen.findByPlaceholderText('provider id')).toBeTruthy()
    expect(settingsSet).not.toHaveBeenCalled()
  })

  it('存过 pi 时打开本页就改回 dsh（不用展开），路由映射照常可编辑', async () => {
    await mount({ models: { agentRuntime: 'pi' } })
    await waitFor(() => expect(settingsSet).toHaveBeenCalledWith('models.agentRuntime', 'dsh'))
    expect(await screen.findByPlaceholderText('provider id')).toBeTruthy()
  })

  it('折叠着打开本页,存过 pi 一样改回 dsh', async () => {
    await mount({ models: { agentRuntime: 'pi', dshRoutes: {} } }, false)
    await waitFor(() => expect(settingsSet).toHaveBeenCalledWith('models.agentRuntime', 'dsh'))
  })

  it('改 / 删 / 增映射均以整对象写 models.dshRoutes', async () => {
    await mount(DSH_SETTINGS)

    // 改: 编辑 deepseek 的路由名(两端空白裁剪), 失焦提交。
    // 已存的映射是设置读回来后才填进输入框的:等它(batch218)
    const input = await routeInput('ds-chat')
    fireEvent.change(input, { target: { value: ' ds-pro ' } })
    fireEvent.blur(input)
    await waitFor(() =>
      expect(settingsSet).toHaveBeenCalledWith('models.dshRoutes', {
        deepseek: 'ds-pro',
        openai: 'gpt-route',
      }),
    )

    // 删: 移除 openai 一行
    fireEvent.click(screen.getByRole('button', { name: /openai/ }))
    await waitFor(() =>
      expect(settingsSet).toHaveBeenLastCalledWith('models.dshRoutes', { deepseek: 'ds-pro' }),
    )

    // 增: 追加一对 moonshot → kimi
    fireEvent.change(screen.getByPlaceholderText('provider id'), { target: { value: 'moonshot' } })
    fireEvent.change(screen.getByPlaceholderText('dsh 路由名'), { target: { value: 'kimi' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() =>
      expect(settingsSet).toHaveBeenLastCalledWith('models.dshRoutes', {
        deepseek: 'ds-pro',
        moonshot: 'kimi',
      }),
    )
  })
})
