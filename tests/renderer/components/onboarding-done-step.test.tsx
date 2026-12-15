// =============================================================
// DoneStep — 完成页「还没有配置 AI 模型」卡的判定与乐观兜底
//
// 2026-12-15 起列服务商的调用会等运行组件解压完(首次启动: SSD + 内存盘约 10 秒,
// 机械盘加杀毒逐文件扫描要久得多)。清单没回来之前这张卡不能一直空着——
// 走得快的新用户点了「开始使用」, 配置模型的入口就错过了。
// 契约:
//  ① 很快查到: 按结果画 / 不画;
//  ② 1.5 秒还没回: 先按「没配置」画, 结果回来再纠正;
//  ③ 查失败不撤卡——查不出来不等于配好了。
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DONE_MODEL_CHECK_OPTIMISTIC_MS,
  DoneStep,
} from '../../../src/renderer/components/onboarding/steps/DoneStep'

const listProvidersMock = vi.fn()

beforeEach(() => {
  listProvidersMock.mockReset()
  ;(window as unknown as { api: unknown }).api = { ai: { listProviders: listProvidersMock } }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete (window as unknown as { api?: unknown }).api
})

const summary = { className: '1班', studentsAdded: 4, studentsFailed: 0, agentsEnabled: 2 }

function renderStep() {
  const onFinish = vi.fn()
  const onGoModels = vi.fn()
  render(
    <DoneStep summary={summary} onFinish={onFinish} onGoModels={onGoModels} primaryBtnRef={{ current: null }} />,
  )
  return { onFinish, onGoModels }
}

const card = () => screen.queryByText('还没有配置 AI 模型')
const keyed = [{ id: 'openai', name: 'OpenAI', hasApiKey: true, supportsOAuth: false, modelCount: 1 }]
const unkeyed = [{ id: 'deepseek', name: 'DeepSeek', hasApiKey: false, supportsOAuth: false, modelCount: 3 }]

describe('DoneStep — 模型配置检查', () => {
  it('兜底时长钉成 1.5 秒', () => {
    expect(DONE_MODEL_CHECK_OPTIMISTIC_MS).toBe(1500)
  })

  it('很快查到已配置: 不画卡', async () => {
    listProvidersMock.mockResolvedValue(keyed)
    renderStep()
    await waitFor(() => expect(listProvidersMock).toHaveBeenCalledTimes(1))
    await act(async () => {
      await Promise.resolve()
    })
    expect(card()).toBeNull()
  })

  it('很快查到没配置: 画卡; 「去配置模型」与「开始使用」各走各的回调', async () => {
    listProvidersMock.mockResolvedValue(unkeyed)
    const { onFinish, onGoModels } = renderStep()
    await screen.findByText('还没有配置 AI 模型')

    fireEvent.click(screen.getByRole('button', { name: /去配置模型/ }))
    expect(onGoModels).toHaveBeenCalledTimes(1)
    expect(onFinish).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '开始使用' }))
    expect(onFinish).toHaveBeenCalledTimes(1)
    expect(onGoModels).toHaveBeenCalledTimes(1)
  })

  it('清单迟迟不回: 1.5 秒后先按「没配置」画卡; 结果回来说已配置, 卡撤掉', async () => {
    vi.useFakeTimers()
    let resolve!: (value: unknown[]) => void
    listProvidersMock.mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    renderStep()
    expect(card()).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DONE_MODEL_CHECK_OPTIMISTIC_MS - 100)
    })
    expect(card()).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(card()).not.toBeNull()

    await act(async () => {
      resolve(keyed)
    })
    expect(card()).toBeNull()
  })

  it('先画了卡, 随后清单的调用抛错: 卡留着', async () => {
    vi.useFakeTimers()
    let reject!: (reason: unknown) => void
    listProvidersMock.mockReturnValue(
      new Promise((_, rej) => {
        reject = rej
      }),
    )
    renderStep()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DONE_MODEL_CHECK_OPTIMISTIC_MS)
    })
    expect(card()).not.toBeNull()

    await act(async () => {
      reject(new Error('WebUI connection closed'))
    })
    expect(card()).not.toBeNull()
  })

  it('清单回的是失败信封: 也当作没查到, 到 1.5 秒照样先画卡', async () => {
    vi.useFakeTimers()
    listProvidersMock.mockResolvedValue({ success: false, error: '模型运行组件没有准备好：x' })
    renderStep()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(card()).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DONE_MODEL_CHECK_OPTIMISTIC_MS - 100)
    })
    expect(card()).not.toBeNull()
  })

  it('结果回来时完成页已经关了: 不再写状态(不报「卸载后更新」)', async () => {
    vi.useFakeTimers()
    let resolve!: (value: unknown[]) => void
    listProvidersMock.mockReturnValue(
      new Promise((r) => {
        resolve = r
      }),
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    renderStep()
    cleanup()
    await act(async () => {
      resolve(keyed)
      await vi.advanceTimersByTimeAsync(DONE_MODEL_CHECK_OPTIMISTIC_MS * 2)
    })
    expect(consoleError).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })
})
