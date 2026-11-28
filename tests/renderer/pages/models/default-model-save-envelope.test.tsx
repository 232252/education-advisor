// =============================================================
// batch 110 — DefaultModelConfig 保存/添加假成功
// ①saveSetting 不查 settings.set / selectDshRoute 的 {success:false}
//   信封 → 显示「已保存」但设置/路由未落盘。
// ②commitCustom 不查 addCustomModel {success:false} → 自定义模型
//   未加入列表仍无提示(useModelsData 同型已修,此处漏网)。
// 契约: 失败信封 → 失败徽标/错误 toast,不出「已保存」。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDshRoute: vi.fn(),
  selectDshRoute: vi.fn(),
  addCustomModel: vi.fn(),
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
}))

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getAPI: () => ({
    ai: {
      getDshRoute: mocks.getDshRoute,
      selectDshRoute: mocks.selectDshRoute,
      addCustomModel: mocks.addCustomModel,
    },
    settings: { get: mocks.settingsGet, set: mocks.settingsSet },
  }),
}))

vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: toastMocks }))

import { DefaultModelConfig } from '../../../../src/renderer/pages/Models/components/DefaultModelConfig'

const providers = [
  { id: 'openai', name: 'OpenAI', supportsOAuth: false, hasApiKey: true, modelCount: 1 },
  { id: 'anthropic', name: 'Anthropic', supportsOAuth: false, hasApiKey: true, modelCount: 0 },
] as never

function renderConfig() {
  return render(
    <DefaultModelConfig
      providers={providers}
      modelsMap={{ openai: [{ id: 'gpt-a', name: 'GPT A' }] } as never}
      modelsLoading={{}}
      onRefreshModels={vi.fn(async () => {})}
    />,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getDshRoute.mockResolvedValue({ provider: 'openai', model: 'gpt-a' })
  mocks.settingsGet.mockResolvedValue({
    models: { defaultProvider: 'openai', highQualityModel: 'gpt-a', lowCostModel: '' },
  })
  mocks.settingsSet.mockResolvedValue({ success: true })
  mocks.selectDshRoute.mockResolvedValue({ provider: 'openai', model: 'gpt-a' })
  mocks.addCustomModel.mockResolvedValue({ id: 'my-model', name: 'my-model' })
})

afterEach(() => {
  cleanup()
})

describe('DefaultModelConfig — 保存信封', () => {
  it('selectDshRoute success:false → 失败徽标,不显示已保存', async () => {
    mocks.selectDshRoute.mockResolvedValue({ success: false, error: 'route rejected' })
    renderConfig()
    await waitFor(() => expect(mocks.getDshRoute).toHaveBeenCalled())
    // 高质量模型下拉选另一模型触发 saveSetting。
    // 「getDshRoute 被调用」≠「结果已经渲染」:模型下拉是路由读回来之后才出现的,等它就位再操作(batch218)
    await waitFor(() => expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2))
    const selects = screen.getAllByRole('combobox')
    fireEvent.change(selects[1], { target: { value: 'gpt-a' } })
    await waitFor(() => expect(mocks.selectDshRoute).toHaveBeenCalled())
    expect(await screen.findByText('保存失败')).toBeTruthy()
    expect(screen.queryByText('已保存')).toBeNull()
  })

  it('settings.set success:false → 失败徽标(HQ 空时选 LQ 走 settings 路径)', async () => {
    // saveSetting('models.lowCostModel', v): model = highQualityModel || v。
    // HQ 初始为空且 LQ 选值 → model=v 非空 → 仍走路由? 不 —
    // path 不在三键内才走 settings;lowCostModel 在三键内。
    // 真正 settings 分支只有 path 不在三键 — 组件内无此调用。
    // 改为: HQ 空 + LQ 空时选 LQ → model=value 非空走路由;
    // 唯一 settings 路径是 provider&&model 为假: HQ 空 + LQ 选 ''(placeholder)。
    // 但 dropdownValue 初始 '' 同值不触发。结论: 该组件 settings.set 分支
    // 仅在 defaultProvider 为空时选模型触发 — 构造 route 返回空 provider。
    mocks.getDshRoute.mockResolvedValue(null)
    mocks.settingsGet.mockResolvedValue({
      models: { defaultProvider: '', highQualityModel: '', lowCostModel: '' },
    })
    mocks.settingsSet.mockResolvedValue({ success: false, error: 'disk full' })
    renderConfig()
    await waitFor(() => expect(mocks.getDshRoute).toHaveBeenCalled())
    // 先选 Provider 让模型区出现(此时 HQ/LQ 空 → saveSetting 走 settings)
    const selects = await screen.findAllByRole('combobox')
    fireEvent.change(selects[0], { target: { value: 'openai' } })
    await waitFor(() => expect(mocks.settingsSet).toHaveBeenCalled())
    expect(await screen.findByText('保存失败')).toBeTruthy()
    expect(screen.queryByText('已保存')).toBeNull()
  })

  it('addCustomModel success:false → 错误 toast,不静默', async () => {
    mocks.addCustomModel.mockResolvedValue({ success: false, error: 'invalid model id' })
    renderConfig()
    await waitFor(() => expect(mocks.getDshRoute).toHaveBeenCalled())
    // 自定义模型输入框同样是路由读回来之后才出现的
    const input = await screen.findByPlaceholderText('例如 gpt-4-turbo-preview')
    fireEvent.change(input, { target: { value: 'my-custom' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(mocks.addCustomModel).toHaveBeenCalled())
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
  })

  it('成功保存 → 已保存徽标(回归锚)', async () => {
    renderConfig()
    await waitFor(() => expect(mocks.getDshRoute).toHaveBeenCalled())
    await waitFor(() => expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2))
    const selects = screen.getAllByRole('combobox')
    fireEvent.change(selects[1], { target: { value: 'gpt-a' } })
    await waitFor(() => expect(mocks.selectDshRoute).toHaveBeenCalled())
    expect(await screen.findByText('已保存')).toBeTruthy()
    expect(toastMocks.error).not.toHaveBeenCalled()
  })
})
