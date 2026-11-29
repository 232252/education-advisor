// =============================================================
// batch 258 — 首页「系统管理 & 诊断」四个动作:失败要说原因,重放 / 导出不可重入
//
// 缺陷形态:useDashboardActions 里四个 catch {} 把异常的原因丢掉,失败信封也一律提示「未知错误」
// (只有导出 HTML 认 stderr)—— 数据引擎没就绪、路径没权限,教师看到的都是「未知错误」。
// 排名重放与导出没有在途标志:重放是基于全部事件日志的批量写,确认框关掉后马上再点一次就并发两份。
// 契约:
//   - 失败提示 = 「动作名失败: 原因」(信封走 getErrorMessage,异常走 errText);
//   - replayEvents / exportHtmlDashboard 有在途标志,在途时再调不发第二次;
//   - 成功路径的文案不变。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toastMocks } from '../../helpers/mock-toast'
import { useDashboardActions } from '../../../../src/renderer/pages/Dashboard/hooks/useDashboardActions'

const mocks = vi.hoisted(() => ({
  doctor: vi.fn(),
  validate: vi.fn(),
  replay: vi.fn(),
  dashboard: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    eaa: { doctor: mocks.doctor, validate: mocks.validate, replay: mocks.replay, dashboard: mocks.dashboard },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

const lastError = () => String(toastMocks.error.mock.calls.at(-1)?.[0])

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useDashboardActions — 失败要说原因', () => {
  it('健康检查回失败信封 → 「健康检查失败: 原因」,不再是「未知错误」', async () => {
    mocks.doctor.mockResolvedValue({ success: false, error: 'eaa not ready' })
    const { result } = renderHook(() => useDashboardActions())
    await act(async () => {
      await result.current.runDoctor()
    })
    expect(lastError()).toContain('健康检查失败')
    expect(lastError()).toContain('eaa not ready')
    expect(result.current.doctorRunning).toBe(false)
  })

  it('健康检查抛异常 → 带上异常的原因', async () => {
    mocks.doctor.mockRejectedValue(new Error('spawn eaa ENOENT'))
    const { result } = renderHook(() => useDashboardActions())
    await act(async () => {
      await result.current.runDoctor()
    })
    expect(lastError()).toContain('健康检查失败')
    expect(lastError()).toContain('spawn eaa ENOENT')
  })

  it('数据验证回失败信封 → 带原因;信封里一个原因字段都没有才退回「未知错误」', async () => {
    mocks.validate.mockResolvedValueOnce({ success: false })
    const { result } = renderHook(() => useDashboardActions())
    await act(async () => {
      await result.current.runValidate()
    })
    expect(lastError()).toContain('数据验证失败')
    expect(lastError()).toContain('未知错误')

    mocks.validate.mockResolvedValueOnce({ success: false, stderr: 'corrupt index' })
    await act(async () => {
      await result.current.runValidate()
    })
    expect(lastError()).toContain('corrupt index')
  })

  it('健康检查成功 → 照常存数据,不报错', async () => {
    mocks.doctor.mockResolvedValue({ success: true, data: { ok: true } })
    const { result } = renderHook(() => useDashboardActions())
    await act(async () => {
      await result.current.runDoctor()
    })
    expect(result.current.doctorData).toEqual({ ok: true })
    expect(toastMocks.error).not.toHaveBeenCalled()
  })
})

describe('useDashboardActions — 排名重放不可重入', () => {
  it('在途时 replayRunning 为 true,再调不发第二次;失败带原因;结束复位', async () => {
    let finish: (value: unknown) => void = () => {}
    mocks.replay.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const { result } = renderHook(() => useDashboardActions())

    let first: Promise<void> | undefined
    act(() => {
      first = result.current.replayEvents()
    })
    expect(result.current.replayRunning).toBe(true)
    await act(async () => {
      await result.current.replayEvents()
    })
    expect(mocks.replay).toHaveBeenCalledTimes(1)

    await act(async () => {
      finish({ success: false, error: 'db locked' })
      await first
    })
    expect(result.current.replayRunning).toBe(false)
    expect(lastError()).toContain('排名重放失败')
    expect(lastError()).toContain('db locked')

    // 落定后可以再发起
    mocks.replay.mockResolvedValueOnce({ success: true })
    await act(async () => {
      await result.current.replayEvents()
    })
    expect(mocks.replay).toHaveBeenCalledTimes(2)
    expect(toastMocks.success).toHaveBeenCalledWith('排名重放完成')
  })

  it('重放抛异常 → 带原因,在途标志复位', async () => {
    mocks.replay.mockRejectedValueOnce(new Error('timeout'))
    const { result } = renderHook(() => useDashboardActions())
    await act(async () => {
      await result.current.replayEvents()
    })
    expect(result.current.replayRunning).toBe(false)
    expect(lastError()).toContain('排名重放失败')
    expect(lastError()).toContain('timeout')
  })
})

describe('useDashboardActions — 导出 HTML 仪表盘', () => {
  it('在途时 exportRunning 为 true,再调不发第二次', async () => {
    let finish: (value: unknown) => void = () => {}
    mocks.dashboard.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const { result } = renderHook(() => useDashboardActions())
    let first: Promise<void> | undefined
    act(() => {
      first = result.current.exportHtmlDashboard()
    })
    expect(result.current.exportRunning).toBe(true)
    await act(async () => {
      await result.current.exportHtmlDashboard()
    })
    expect(mocks.dashboard).toHaveBeenCalledTimes(1)
    await act(async () => {
      finish({ success: true, data: '/tmp/dash.html' })
      await first
    })
    expect(result.current.exportRunning).toBe(false)
    expect(String(toastMocks.success.mock.calls.at(-1)?.[0])).toContain('/tmp/dash.html')
  })

  it('失败带原因(信封的 error 与异常都认)', async () => {
    mocks.dashboard.mockResolvedValueOnce({ success: false, error: 'permission denied' })
    const { result } = renderHook(() => useDashboardActions())
    await act(async () => {
      await result.current.exportHtmlDashboard()
    })
    expect(lastError()).toContain('导出 HTML 仪表盘失败')
    expect(lastError()).toContain('permission denied')

    mocks.dashboard.mockRejectedValueOnce(new Error('disk full'))
    await act(async () => {
      await result.current.exportHtmlDashboard()
    })
    expect(lastError()).toContain('disk full')
  })
})
