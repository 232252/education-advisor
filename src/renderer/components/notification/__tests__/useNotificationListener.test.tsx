// =============================================================
// useNotificationListener — 事件→通知转换测试
// 验证: agent 状态事件(error/aborted/result)与 cron 状态事件
//       (error/skipped_circuit_breaker/飞书 success)被转为对应通知;
//       批完汇报(grading.onCompleted)转成批改来源的通知, 点开直达那个任务
// =============================================================

import type { AgentStatusPayload, CronTask, GradingCompletedEvent } from '@shared/types'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setWebUiRuntime } from '../../../lib/runtime-env'
import { useAgentStore } from '../../../stores/agent/store'
import { useGradingCompletionStore } from '../../../stores/gradingCompletionStore'
import { useNotificationStore } from '../../../stores/notificationStore'
import { _resetCronNameCacheForTest, useNotificationListener } from '../useNotificationListener'

// cron 状态回调捕获器 — window.api.cron.onStatusUpdate 拿到回调后手动触发
let cronCallback: ((raw: unknown) => void) | null = null
// 批完汇报回调捕获器 — window.api.grading.onCompleted 拿到回调后手动触发
let gradingCallback: ((event: GradingCompletedEvent) => void) | null = null
const cronListMock = vi.fn<() => Promise<CronTask[]>>()

/** 装上批改域的 API(缺省的 window.api 没有 grading: 模拟旧版 preload 或订阅不可用) */
function installGradingApi() {
  ;(window as unknown as { api: { grading?: unknown } }).api.grading = {
    onCompleted: (cb: (event: GradingCompletedEvent) => void) => {
      gradingCallback = cb
      return () => {
        gradingCallback = null
      }
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setWebUiRuntime(false)
  localStorage.clear()
  useNotificationStore.getState().clear()
  useGradingCompletionStore.getState().clear()
  _resetCronNameCacheForTest()
  cronCallback = null
  gradingCallback = null
  cronListMock.mockResolvedValue([])
  ;(window as unknown as { api: unknown }).api = {
    cron: {
      list: cronListMock,
      onStatusUpdate: (cb: (raw: unknown) => void) => {
        cronCallback = cb
        return () => {
          cronCallback = null
        }
      },
    },
  }
})

afterEach(() => {
  cleanup()
  setWebUiRuntime(false)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (window as unknown as { api?: unknown }).api
})

/** 探针组件 — 挂载 listener hook */
function Probe() {
  useNotificationListener()
  return null
}

/** 触发 agent 状态事件: 直接调真实 agentStore 的派生总线入口 */
function emitAgentEvent(payload: AgentStatusPayload) {
  useAgentStore.getState()._handleStatusUpdate(payload)
}

describe('useNotificationListener — agent 事件', () => {
  it('running 状态不产生通知', () => {
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'running' })
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
  })

  it('error 状态 → 错误通知,含 agent 名与错误信息', () => {
    useAgentStore.setState({
      agents: [
        {
          id: 'a1',
          name: '学情分析',
          role: '',
          description: '',
          enabled: true,
          modelTier: 'high_quality',
          schedule: [],
          capabilities: [],
          status: 'idle',
        },
      ],
    })
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'error', error: 'API 超时' })
    const items = useNotificationStore.getState().notifications
    expect(items).toHaveLength(1)
    expect(items[0].source).toBe('agent')
    expect(items[0].level).toBe('error')
    expect(items[0].title).toContain('学情分析')
    expect(items[0].message).toBe('API 超时')
    expect(items[0].target).toBe('/agents?agent_id=a1')
  })

  it('idle + aborted → 中止通知(info)', () => {
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'idle', aborted: true })
    const items = useNotificationStore.getState().notifications
    expect(items).toHaveLength(1)
    expect(items[0].level).toBe('info')
    expect(items[0].title).toContain('中止')
  })

  it('idle + result(success) → 成功通知,含输出摘要', () => {
    render(<Probe />)
    emitAgentEvent({
      agentId: 'a1',
      status: 'idle',
      result: {
        id: 'e1',
        agentId: 'a1',
        prompt: 'p',
        output: '分析完成,共 45 名学生成绩已汇总。',
        startedAt: Date.now(),
        durationMs: 1000,
        tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        cost: 0,
        status: 'success',
      },
    })
    const items = useNotificationStore.getState().notifications
    expect(items).toHaveLength(1)
    expect(items[0].level).toBe('success')
    expect(items[0].message).toContain('45 名学生')
  })

  it('idle + result(error) → 错误通知', () => {
    render(<Probe />)
    emitAgentEvent({
      agentId: 'a1',
      status: 'idle',
      result: {
        id: 'e1',
        agentId: 'a1',
        prompt: 'p',
        output: '',
        startedAt: Date.now(),
        durationMs: 1000,
        tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        cost: 0,
        status: 'error',
      },
    })
    const items = useNotificationStore.getState().notifications
    expect(items).toHaveLength(1)
    expect(items[0].level).toBe('error')
  })

  it('idle 无 result 无 aborted → 不通知', () => {
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'idle' })
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
  })

  it('未挂载 listener 时事件不产生通知', () => {
    emitAgentEvent({ agentId: 'a1', status: 'error', error: 'x' })
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
  })
})

describe('useNotificationListener — Web 系统通知', () => {
  function installNotification(permission: NotificationPermission) {
    const ctor = vi.fn()
    Object.assign(ctor, { permission, requestPermission: vi.fn(async () => permission) })
    vi.stubGlobal('Notification', ctor)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    return ctor
  }

  it('Web 已授权且前台时同时发送系统通知和应用内通知', () => {
    const ctor = installNotification('granted')
    setWebUiRuntime(true)
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'error', error: 'API 超时' })
    expect(ctor).toHaveBeenCalledTimes(1)
    expect(useNotificationStore.getState().notifications).toHaveLength(1)
  })

  it('后台时回退应用内通知，不发送系统通知', () => {
    const ctor = installNotification('granted')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    setWebUiRuntime(true)
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'error', error: 'API 超时' })
    expect(ctor).not.toHaveBeenCalled()
    expect(useNotificationStore.getState().notifications).toHaveLength(1)
  })

  it('拒绝授权或不支持时保留应用内通知', () => {
    installNotification('denied')
    setWebUiRuntime(true)
    const { unmount } = render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'error', error: 'API 超时' })
    expect(useNotificationStore.getState().notifications).toHaveLength(1)
    unmount()
    vi.stubGlobal('Notification', undefined)
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'error', error: 'still in app' })
    expect(useNotificationStore.getState().notifications).toHaveLength(2)
  })

  it('Electron 不调用浏览器 Notification', () => {
    const ctor = installNotification('granted')
    render(<Probe />)
    emitAgentEvent({ agentId: 'a1', status: 'error', error: 'desktop' })
    expect(ctor).not.toHaveBeenCalled()
    expect(useNotificationStore.getState().notifications).toHaveLength(1)
  })
})

describe('useNotificationListener — cron 事件', () => {
  it('error 状态 → 错误通知,任务名从 cron.list 解析', async () => {
    cronListMock.mockResolvedValue([
      { id: 't1', name: '每日学情汇总', agentId: 'a1', schedule: '0 8 * * *', enabled: true },
    ] as unknown as CronTask[])
    render(<Probe />)
    cronCallback?.({ taskId: 't1', lastStatus: 'error' })
    // 异步 resolveCronTask → 等 microtask 队列
    await vi.waitFor(() => {
      expect(useNotificationStore.getState().notifications).toHaveLength(1)
    })
    const items = useNotificationStore.getState().notifications
    expect(items[0].source).toBe('cron')
    expect(items[0].level).toBe('error')
    expect(items[0].title).toContain('每日学情汇总')
    expect(items[0].target).toBe('/scheduler')
  })

  it('skipped_circuit_breaker → 警告通知', async () => {
    render(<Probe />)
    cronCallback?.({ taskId: 't1', lastStatus: 'skipped_circuit_breaker' })
    await vi.waitFor(() => {
      expect(useNotificationStore.getState().notifications).toHaveLength(1)
    })
    const items = useNotificationStore.getState().notifications
    expect(items[0].level).toBe('warning')
    expect(items[0].title).toContain('熔断')
  })

  it('飞书同步任务(__feishu__) success → 成功通知', async () => {
    cronListMock.mockResolvedValue([
      { id: 't2', name: '飞书同步', agentId: '__feishu__', schedule: '0 * * * *', enabled: true },
    ] as unknown as CronTask[])
    render(<Probe />)
    cronCallback?.({ taskId: 't2', lastStatus: 'success' })
    await vi.waitFor(() => {
      expect(useNotificationStore.getState().notifications).toHaveLength(1)
    })
    const items = useNotificationStore.getState().notifications
    expect(items[0].level).toBe('success')
    expect(items[0].title).toContain('飞书同步完成')
  })

  it('agent 型任务 success 不通知(由 agent 事件覆盖)', async () => {
    cronListMock.mockResolvedValue([
      { id: 't3', name: '普通任务', agentId: 'a1', schedule: '0 * * * *', enabled: true },
    ] as unknown as CronTask[])
    render(<Probe />)
    cronCallback?.({ taskId: 't3', lastStatus: 'success' })
    // 等待异步解析完成(无通知产生)
    await vi.waitFor(() => expect(cronListMock).toHaveBeenCalled())
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
  })

  it('无 taskId 的 cron 事件被忽略', () => {
    render(<Probe />)
    cronCallback?.({ lastStatus: 'error' })
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
  })
})

describe('useNotificationListener — 批完汇报', () => {
  const NONE = { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 }
  const eventOf = (extra: Partial<GradingCompletedEvent>): GradingCompletedEvent => ({
    taskId: 't1',
    taskName: '九班专题',
    kind: 'exam',
    status: 'review',
    gradedCount: 28,
    failedCount: 0,
    aborted: false,
    published: false,
    heldBack: false,
    attention: NONE,
    ...extra,
  })

  it('有需要你看的卷: 批改来源的提醒通知, 详情带那段话, 点开直达那个任务', () => {
    installGradingApi()
    render(<Probe />)
    gradingCallback?.(
      eventOf({
        heldBack: true,
        attention: { ...NONE, failed: 2, total: 2 },
        summary: '整体不错,第 1 题要多讲。',
      }),
    )
    const items = useNotificationStore.getState().notifications
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      source: 'grading',
      level: 'warning',
      title: '批完了，2 份需要你看 — 九班专题',
      message: '整体不错,第 1 题要多讲。',
      target: '/grading?task_id=t1',
    })
    // 同一条汇报也记进批改页读的那份(汇报卡 / 一键全包的结果卡 / 列表刷新)
    expect(useGradingCompletionStore.getState().completions.t1).toMatchObject({
      taskId: 't1',
      heldBack: true,
      gradedCount: 28,
    })
  })

  it('已发布 → 成功通知; 没能开始批改 → 错误通知(详情是原因)', () => {
    installGradingApi()
    render(<Probe />)
    gradingCallback?.(eventOf({ published: true, status: 'published' }))
    gradingCallback?.(eventOf({ error: '模型没拟出标准', gradedCount: 0, status: 'ready' }))
    const items = useNotificationStore.getState().notifications
    expect(items).toHaveLength(2)
    expect(items[1]).toMatchObject({ level: 'success', title: '批完了，成绩已发布 — 九班专题' })
    expect(items[0]).toMatchObject({
      level: 'error',
      title: '批改没能开始 — 九班专题',
      message: '模型没拟出标准',
    })
  })

  it('没有任务号的汇报被忽略', () => {
    installGradingApi()
    render(<Probe />)
    gradingCallback?.({} as never)
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
    expect(useGradingCompletionStore.getState().completions).toEqual({})
  })

  it('任务名里有特殊字符时跳转目标里的任务号照常编码', () => {
    installGradingApi()
    render(<Probe />)
    gradingCallback?.(eventOf({ taskId: 't 1/&' }))
    expect(useNotificationStore.getState().notifications[0]?.target).toBe(
      '/grading?task_id=t%201%2F%26',
    )
  })

  it('批改域的订阅不可用时(旧 preload): 监听器照常挂载, agent 通知不受影响', () => {
    // beforeEach 装的 window.api 里没有 grading
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      render(<Probe />)
      expect(gradingCallback).toBeNull()
      emitAgentEvent({ agentId: 'a1', status: 'error', error: 'x' })
      expect(useNotificationStore.getState().notifications).toHaveLength(1)
      expect(spy).toHaveBeenCalledWith(
        '[Notifications] grading listener init failed:',
        expect.anything(),
      )
    } finally {
      spy.mockRestore()
    }
  })

  it('卸载时退订: 事件源那边的回调被释放', () => {
    installGradingApi()
    const { unmount } = render(<Probe />)
    expect(gradingCallback).toBeInstanceOf(Function)
    unmount()
    expect(gradingCallback).toBeNull()
  })
})
