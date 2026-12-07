// =============================================================
// ProviderEditor — 服务商展开后的编辑卡
// 「测试连接」结果行: 连接测试失败(testConnection 回 success:false)→ 一句话人话 + 状态码,
// 厂商原文要点「详情」才展开,不再把 `dsh turn error: 400 {…}` 整段倾倒进卡片;
// 成功、保存密钥失败等其余状态的文案不变。
// 另盖: API Key 一行(遮蔽输入框 + label)与 隐藏 / 取消隐藏 两个按钮的取舍。
// =============================================================

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderInfo } from '@shared/types'

vi.mock('../../../../src/renderer/lib/ipc-client', async () =>
  (await import('../../helpers/models-api-mock')).mockIpcClient,
)
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { resetModelsApiMocks } from '../../helpers/models-api-mock'
import type { ProviderTestState } from '../../../../src/renderer/pages/Models/hooks/useModelsData'
import { ProviderEditor } from '../../../../src/renderer/pages/Models/components/ProviderEditor'

const PROVIDER: ProviderInfo = {
  id: 'minimax-cn',
  name: 'MiniMax（中国）',
  supportsOAuth: false,
  hasApiKey: true,
  modelCount: 4,
}

/** 2026-12-07 模型页对 MiniMax（中国）点「测试连接」时实际抛回的那一段 */
const MINIMAX_THINKING_400 =
  'dsh turn error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"invalid params, model \\"MiniMax-M3.1-Flash\\" requires adaptive thinking; thinking.type=\\"disabled\\" (including reasoning.effort=none) is not allowed (2013)"},"request_id":"076595e22b453b8bc97b70d78249c683"}'

const noop = () => {}
const baseProps = {
  models: [],
  modelsLoading: false,
  apiKeyInput: '',
  onApiKeyChange: noop,
  onTest: noop,
  onDeleteKey: noop,
}

function mount(testResult?: ProviderTestState) {
  const utils = render(<ProviderEditor provider={PROVIDER} {...baseProps} testResult={testResult} />)
  return { ...utils, text: () => utils.container.textContent ?? '' }
}

beforeEach(() => {
  resetModelsApiMocks()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ProviderEditor — 测试连接的结果行', () => {
  it('连接测试失败:一句话人话 + 状态码,原文要点详情才出现', () => {
    const { text } = mount({
      kind: 'error',
      key: 'page.models.test.fail',
      vars: { err: MINIMAX_THINKING_400 },
    })
    expect(text()).toContain('这个模型必须开启思考')
    expect(text()).toContain('HTTP 400')
    expect(text()).toContain('错误码 2013')
    expect(text()).not.toContain('request_id')
    expect(text()).not.toContain('失败:')
    fireEvent.click(screen.getByRole('button', { name: '详情' }))
    expect(text()).toContain('request_id')
  })

  it('成功:仍是「连接成功 (ms) [model]」', () => {
    const { text } = mount({
      kind: 'ok',
      key: 'page.models.test.ok',
      vars: { ms: 412, model: 'MiniMax-M3.1-Flash' },
    })
    expect(text()).toContain('连接成功 (412ms) [MiniMax-M3.1-Flash]')
  })

  it('连上了但密钥没存上:文案不变(不是厂商报错,不走人话那一套)', () => {
    const { text } = mount({ kind: 'error', key: 'page.models.test.keySaveFailed' })
    expect(text()).toContain('连接成功,但 API Key 保存失败')
    expect(screen.queryByRole('button', { name: '详情' })).toBeNull()
  })

  it('没有结果时不渲染结果行', () => {
    mount()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('ProviderEditor — API Key 一行', () => {
  it('密钥输入框是遮蔽的密码框,带能被 label 指到的 id;输入与测试各走各的回调', () => {
    const onApiKeyChange = vi.fn()
    const onTest = vi.fn()
    render(
      <ProviderEditor
        provider={PROVIDER}
        {...baseProps}
        onApiKeyChange={onApiKeyChange}
        onTest={onTest}
      />,
    )
    const input = screen.getByLabelText('API Key') as HTMLInputElement
    expect(input.id).toBe('apikey-minimax-cn')
    expect(input.type).toBe('password')
    fireEvent.change(input, { target: { value: 'sk-new' } })
    expect(onApiKeyChange).toHaveBeenCalledWith('minimax-cn', 'sk-new')
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
    expect(onTest).toHaveBeenCalledWith('minimax-cn')
  })

  it('已保存密钥时输入框的提示是「已保存」; 没保存过时提示去输入, 且没有「删除」按钮', () => {
    const first = render(<ProviderEditor provider={PROVIDER} {...baseProps} />)
    expect(screen.getByLabelText('API Key').getAttribute('placeholder')).toBe(
      '已保存（输入新值覆盖）',
    )
    expect(screen.getByRole('button', { name: '删除' })).toBeTruthy()
    first.unmount()

    render(<ProviderEditor provider={{ ...PROVIDER, hasApiKey: false }} {...baseProps} />)
    expect(screen.getByLabelText('API Key').getAttribute('placeholder')).toBe('输入 API Key...')
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()
  })
})

describe('ProviderEditor — 隐藏 / 取消隐藏', () => {
  it('没隐藏的服务商给「隐藏这家服务商」', () => {
    const onHideProvider = vi.fn()
    render(<ProviderEditor provider={PROVIDER} {...baseProps} onHideProvider={onHideProvider} />)
    fireEvent.click(screen.getByRole('button', { name: '隐藏这家服务商' }))
    expect(onHideProvider).toHaveBeenCalledWith('minimax-cn')
    expect(screen.queryByRole('button', { name: '取消隐藏' })).toBeNull()
  })

  it('已隐藏的服务商给「取消隐藏」,不再给「隐藏」', () => {
    const onUnhideProvider = vi.fn()
    const onHideProvider = vi.fn()
    render(
      <ProviderEditor
        provider={{ ...PROVIDER, hidden: true }}
        {...baseProps}
        onHideProvider={onHideProvider}
        onUnhideProvider={onUnhideProvider}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '取消隐藏' }))
    expect(onUnhideProvider).toHaveBeenCalledWith('minimax-cn')
    expect(screen.queryByRole('button', { name: '隐藏这家服务商' })).toBeNull()
  })
})
