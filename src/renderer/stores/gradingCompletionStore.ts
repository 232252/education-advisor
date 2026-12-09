// =============================================================
// gradingCompletionStore — 批完汇报(按任务号留最近一次,只在内存里)
// 事件源是全局挂载的 useNotificationListener(grading.onCompleted);批改页的汇报卡、
// 一键全包的结果卡、列表刷新都从这里读 —— 换页再回来也还知道
// 「这一次是不是被拦下没发布」。不持久化: 重启后任务状态本身就说明结果。
// =============================================================

import type { GradingCompletedEvent } from '@shared/types'
import { create } from 'zustand'

interface GradingCompletionState {
  completions: Record<string, GradingCompletedEvent>
  /** 记下一条批完汇报(同一任务只留最近一次) */
  record: (event: GradingCompletedEvent) => void
  clear: () => void
}

export const useGradingCompletionStore = create<GradingCompletionState>((set) => ({
  completions: {},
  record: (event) => set((s) => ({ completions: { ...s.completions, [event.taskId]: event } })),
  clear: () => set({ completions: {} }),
}))
