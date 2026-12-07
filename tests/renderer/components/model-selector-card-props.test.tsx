// =============================================================
// ModelSelector — 「当前模型」卡用到的三个可选开关
// ①autoSelect={false}:没有选中项时不要替教师挑一个(对话页要自动挑,模型页不要——
//   没选就是没选,挑了还写进 dsh 的当前模型)。
// ②label:触发按钮显示指定的文字(卡片标题已经写着模型名)。
// ③panelAlign="right":下拉面板右对齐(按钮在卡片右上角,左对齐会伸出页面右缘)。
// 三个都有缺省值,对话页里的用法不变。
// =============================================================

import { fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../helpers/window-api'

const listProvidersMock = vi.fn()
const listModelsMock = vi.fn()
const settingsGetMock = vi.fn()

vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  listProvidersMock.mockResolvedValue([
    { id: 'p1', name: 'P1', modelCount: 1, hasApiKey: true, hidden: false, supportsOAuth: false },
  ])
  listModelsMock.mockResolvedValue([{ id: 'm1', name: 'M1' }])
  settingsGetMock.mockResolvedValue({ models: {} })
  setWindowApi({
    ai: { listProviders: listProvidersMock, listModels: listModelsMock },
    settings: { get: settingsGetMock },
  })
})
afterEach(() => {
  clearWindowApi()
})

import { ModelSelector } from '../../../src/renderer/components/ModelSelector'

describe('ModelSelector — 当前模型卡用的可选开关', () => {
  it('autoSelect={false}:没有选中项时不替教师挑模型', async () => {
    const onSelect = vi.fn()
    render(<ModelSelector selectedProvider="" selectedModel="" onSelect={onSelect} autoSelect={false} />)
    await waitFor(() => expect(listProvidersMock).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 50))
    expect(onSelect).not.toHaveBeenCalled()
    expect(settingsGetMock).not.toHaveBeenCalled()
  })

  it('缺省仍然自动挑(对话页的行为不变)', async () => {
    const onSelect = vi.fn()
    render(<ModelSelector selectedProvider="" selectedModel="" onSelect={onSelect} />)
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('p1', 'm1'))
  })

  it('label:触发按钮显示指定文字,不再是模型名', () => {
    const { getByRole } = render(
      <ModelSelector selectedProvider="p1" selectedModel="m1" onSelect={() => {}} label="更换模型" />,
    )
    // 按钮里还有两个带无障碍名称的图标,按「包含」找
    const trigger = getByRole('button', { name: /更换模型/ })
    expect(trigger.textContent).toContain('更换模型')
  })

  it('panelAlign="right":面板右对齐;缺省左对齐', () => {
    const { container, rerender } = render(
      <ModelSelector selectedProvider="p1" selectedModel="m1" onSelect={() => {}} panelAlign="right" />,
    )
    fireEvent.click(container.querySelector('button') as HTMLButtonElement)
    expect(container.querySelector('.right-0')).not.toBeNull()
    rerender(<ModelSelector selectedProvider="p1" selectedModel="m1" onSelect={() => {}} />)
    expect(container.querySelector('.right-0')).toBeNull()
  })
})
