// =============================================================
// batch 46 — AI 录入重试后旧定时器不得抹掉新订阅引用
// 复现: 第一次解析收到 error → aiParsing=false 可立即重试;
// 第二次解析把 unsub2 存入共享 ref;第一次的 30s 定时器回调
// 无条件 aiStreamUnsubRef.current=null / aiStreamTimerRef.current=null,
// 抹掉第二次的跟踪 → 卸载时 unsub2 永不调用(监听器泄漏),
// timer2 也不再被清理(卸载后仍触发 setState)。
// 契约: 定时器回调只清自己的引用(身份比对);卸载时 unsub2 被调用。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import type { EAAStudent } from '@shared/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  onStream: vi.fn(),
  chat: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    ai: { onStream: mocks.onStream, chat: mocks.chat },
    academic: { createExam: vi.fn() },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { useChatStore } from '../../../../src/renderer/stores/chat/store'
import { useGradeEntry } from '../../../../src/renderer/pages/Academics/hooks/useGradeEntry'

const student = (name: string): EAAStudent =>
  ({ name, class_id: 'c1', status: 'Active' }) as EAAStudent
const STABLE_STUDENTS = [student('张三'), student('李四')]

type StreamEvent = { type: string; delta?: string; message?: string; sessionId?: string }

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({ currentProvider: 'prov', currentModel: 'model1' })
})

describe('AI 录入重试 — 订阅生命周期', () => {
  it('error 后重试: 旧定时器不抹新订阅,卸载时新订阅被取消', async () => {
    vi.useFakeTimers()
    try {
      const unsub1 = vi.fn()
      const unsub2 = vi.fn()
      let handler1!: (e: StreamEvent) => void
      let handler2!: (e: StreamEvent) => void
      mocks.onStream
        .mockImplementationOnce((cb: (e: StreamEvent) => void) => {
          handler1 = cb
          return unsub1
        })
        .mockImplementationOnce((cb: (e: StreamEvent) => void) => {
          handler2 = cb
          return unsub2
        })
      mocks.chat.mockResolvedValue({ sessionId: 'sess-1' })

      const { result, unmount } = renderHook(() =>
        useGradeEntry({
          studentName: '张三',
          students: STABLE_STUDENTS,
          subjects: [],
          subjectMap: {},
          exams: [],
          currentGrades: [],
          onSaved: vi.fn(),
          onExamCreated: vi.fn(),
        }),
      )
      act(() => result.current.setAiInputText('第一次'))
      await act(async () => {
        await result.current.handleAIParse()
      })
      // 第一次解析收到 error → 解析态结束,可重试
      act(() => handler1({ type: 'error', message: '超载', sessionId: 'sess-1' }))
      expect(result.current.aiParsing).toBe(false)

      // 10s 后重试(第二次订阅建立;timer1 在 t=30s,timer2 在 t=40s,
      // 错开触发时刻才能命中「旧定时器抹掉新引用」分支)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      act(() => result.current.setAiInputText('第二次'))
      await act(async () => {
        await result.current.handleAIParse()
      })
      expect(result.current.aiParsing).toBe(true)
      expect(handler2).toBeTruthy()

      // 推进到 t=30s: 只有第一次的定时器触发 — 只应清理它自己的订阅
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000)
      })
      expect(unsub1).toHaveBeenCalledTimes(1)

      // 卸载: 第二次订阅必须被取消(缺陷下 ref 已被旧定时器抹空)
      unmount()
      expect(unsub2).toHaveBeenCalledTimes(1)

      // 再推进 30s: timer2 应已在卸载时清理,不得再触发第二次退订
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(unsub2).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})