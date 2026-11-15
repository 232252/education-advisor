// =============================================================
// Agent 运行 slice — runAgent / abortAgent / clearOutput
// =============================================================

import { t } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { toast } from '../toastStore'
import { _flushLiveOutput, resetLiveOutputBuffer } from './live-output'
import type { AgentSet, AgentState } from './types'

export function createRunSlice(
  set: AgentSet,
): Pick<AgentState, 'runAgent' | 'abortAgent' | 'clearOutput'> {
  return {
    runAgent: async (id, prompt) => {
      // PERF: 启动新 run 前先 flush 旧输出并清空批处理缓冲
      _flushLiveOutput(set)
      resetLiveOutputBuffer()
      set({
        liveOutput: '',
        liveToolCalls: [],
        isRunning: true,
        lastExecution: null,
        lastError: null,
      })
      try {
        const res = await getAPI().agent.runManual(id, prompt)
        // 防呆: 前置校验失败(agent 被删/停用)返回 {success:false} 而非
        // reject,也无事件到达 → isRunning 永久 true 锁死 RunTab。显式抛错。
        if (res && typeof res === 'object' && 'success' in res && !res.success) {
          throw new Error(res.message || t('toast.agent.runFailed', 'Agent 启动失败'))
        }
      } catch (err) {
        console.error('[AgentStore] Failed to run agent:', err)
        toast.error(t('toast.agent.runFailed', '执行 Agent 失败'))
        set({ isRunning: false })
      }
    },

    abortAgent: async (id) => {
      try {
        await getAPI().agent.abort(id)
        set({ isRunning: false })
      } catch (err) {
        console.error('[AgentStore] Failed to abort agent:', err)
        toast.error(t('toast.agent.abortFailed', '中止 Agent 失败'))
      }
    },

    clearOutput: () => {
      // PERF: 清理批处理缓冲,避免遗留的 timer 在 clear 后再次 set
      resetLiveOutputBuffer()
      set({ liveOutput: '', liveToolCalls: [], lastExecution: null, lastError: null })
    },
  }
}
