// =============================================================
// ProviderCard — 「测试连接」结果行的三种形态
// 契约: 连接测试失败(testConnection 回 success:false)→ 一句话人话 + 状态码,
// 厂商原文要点「详情」才展开,不再把 `dsh turn error: 400 {…}` 整段倾倒进卡片;
// 成功、保存密钥失败等其余状态的文案不变。
// =============================================================

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderInfo } from '@shared/types'

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))

vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: toastMocks }))

import type { ProviderTestState } from '../../../../src/renderer/pages/Models/hooks/useModelsData'
import { ProviderCard } from '../../../../src/renderer/pages/Models/components/ProviderCard'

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

function mount(testResult?: ProviderTestState) {
  const utils = render(
    <ProviderCard
      provider={PROVIDER}
      expanded
      models={[]}
      modelsLoading={false}
      apiKeyInput=""
      testResult={testResult}
      onExpand={() => {}}
      onApiKeyChange={() => {}}
      onTest={() => {}}
      onDeleteKey={() => {}}
    />,
  )
  return { ...utils, text: () => utils.container.textContent ?? '' }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ProviderCard — 测试连接的结果行', () => {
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
