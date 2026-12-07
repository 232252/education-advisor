// =============================================================
// batch 142 — 模型编辑保存: 空串/非正整数触发整批拒绝且表单无条件关闭
// 缺陷: Number('')=0 → 主进程 validateModelNumbers 拒收整批 updates,
// 渲染端不 await 结果无条件 setEditingModelId(null) → 名称/BaseURL 等
// 合法修改一并丢失,教师须重新逐项填写(batch68 RubricEditor 同型漏网)。
// 契约: ①空串/非正整数前端拒绝并提示,不发 IPC,编辑态保留;
// ②更新失败(信封)编辑态保留;③成功才关闭编辑态。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, ProviderInfo } from '@shared/types'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
}))
const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async () =>
  (await import('../../helpers/models-api-mock')).mockIpcClient,
)
vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: toastMocks }))

import { resetModelsApiMocks } from '../../helpers/models-api-mock'
import { ProviderEditor } from '../../../../src/renderer/pages/Models/components/ProviderEditor'

const MODEL: ModelInfo = {
  id: 'my-model',
  name: 'My Model',
  providerId: 'gw',
  api: 'openai-completions',
  contextWindow: 32768,
  maxOutputTokens: 4096,
  costPerInputToken: 0,
  costPerOutputToken: 0,
  costCacheRead: 0,
  costCacheWrite: 0,
  supportsReasoning: false,
  supportsImage: false,
  baseUrl: '',
  isCustom: true,
}

const PROVIDER: ProviderInfo = {
  id: 'gw',
  name: 'Gateway',
  supportsOAuth: false,
  hasApiKey: true,
  modelCount: 1,
}

function mount(onUpdate = mocks.update) {
  render(
    <ProviderEditor
      provider={PROVIDER}
      models={[MODEL]}
      modelsLoading={false}
      apiKeyInput=""
      onApiKeyChange={() => {}}
      onTest={() => {}}
      onDeleteKey={() => {}}
      onUpdateCustomModel={onUpdate}
    />,
  )
  fireEvent.click(screen.getByTitle('编辑属性'))
}

/** 编辑态的数字输入按 DOM 顺序: [0]=上下文窗口 [1]=最大输出 [2]/[3]=费用 */
function numberInputs(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll('input[type="number"]')) as HTMLInputElement[]
}

beforeEach(() => {
  vi.clearAllMocks()
  resetModelsApiMocks()
  mocks.update.mockResolvedValue(true)
})
afterEach(() => {
  cleanup()
})

describe('模型编辑(ProviderEditor → ModelTable)— 防呆与失败保留', () => {
  it('清空上下文窗口: 前端拒绝不发 IPC,编辑态保留', async () => {
    mount()
    fireEvent.change(numberInputs()[0], { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(toastMocks.warning.mock.calls.length + toastMocks.error.mock.calls.length).toBeGreaterThan(0),
    )
    expect(mocks.update).not.toHaveBeenCalled()
    // 编辑态保留(保存按钮仍在)
    expect(screen.getByRole('button', { name: '保存' })).toBeTruthy()
  })

  it('小数上下文窗口: 前端拒绝(主进程要求正整数)', async () => {
    mount()
    fireEvent.change(numberInputs()[0], { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(toastMocks.warning.mock.calls.length + toastMocks.error.mock.calls.length).toBeGreaterThan(0),
    )
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('更新失败(返回 false): 编辑态保留不丢修改', async () => {
    mocks.update.mockResolvedValue(false)
    mount()
    fireEvent.change(numberInputs()[0], { target: { value: '65536' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: '保存' })).toBeTruthy())
  })

  it('更新成功: 关闭编辑态(回归锚)', async () => {
    mount()
    fireEvent.change(numberInputs()[0], { target: { value: '65536' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1))
    expect(mocks.update.mock.calls[0][2]).toMatchObject({ contextWindow: 65536 })
    await waitFor(() => expect(screen.queryByRole('button', { name: '保存' })).toBeNull())
  })
})