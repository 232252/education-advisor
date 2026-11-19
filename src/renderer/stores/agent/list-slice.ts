// =============================================================
// Agent 列表 slice — fetchAgents / toggleAgent / updateAgent
// =============================================================

import type { AgentDetail, AgentListItem } from '@shared/types'
import { t } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { toast } from '../toastStore'
import type { AgentGet, AgentSet, AgentState } from './types'

/** fetchAgents 请求令牌:连点刷新/与 updateAgent 并发时旧列表不得覆盖新数据 */
let _fetchAgentsReqId = 0

export function createListSlice(
  set: AgentSet,
  get: AgentGet,
): Pick<AgentState, 'fetchAgents' | 'toggleAgent' | 'updateAgent'> {
  return {
    fetchAgents: async () => {
      const reqId = ++_fetchAgentsReqId
      set({ loading: true })
      try {
        const agents = await getAPI().agent.list()
        // 竞态守卫:期间已有更新的请求 → 丢弃本次晚到响应
        if (reqId !== _fetchAgentsReqId) return
        set({ agents, loading: false })
      } catch (err) {
        if (reqId !== _fetchAgentsReqId) return
        console.error('[AgentStore] Failed to fetch agents:', err)
        toast.error(t('toast.agent.loadFailed', '加载 Agent 列表失败'))
        set({ loading: false })
      }
    },

    toggleAgent: async (id, enabled) => {
      try {
        const res = await getAPI().agent.toggle(id, enabled)
        // 防呆: agent 已删/IPC 业务失败返回 {success:false} 而非 reject,
        // 原不查信封仍本地翻转 enabled → UI 假启用,重启回退。
        if (res && typeof res === 'object' && 'success' in res && !res.success) {
          toast.error(t(enabled ? 'toast.agent.enableFailed' : 'toast.agent.disableFailed'))
          return
        }
        set((s) => ({
          agents: s.agents.map((a) => (a.id === id ? { ...a, enabled } : a)),
        }))
      } catch (err) {
        console.error('[AgentStore] Failed to toggle agent:', err)
        toast.error(t(enabled ? 'toast.agent.enableFailed' : 'toast.agent.disableFailed'))
        throw err
      }
    },

    updateAgent: async (id, patch) => {
      // batch127: 业务失败已提示具体原因,catch 不得再追加通用文案覆盖 —
      // 教师看到的最终提示丢失真实原因(如"名字重复")。
      let businessToasted = false
      try {
        const result = await getAPI().agent.update(id, patch)
        if (!result.success) {
          toast.error(result.error || t('toast.agent.updateFailed'))
          businessToasted = true
          // batch48: surface failure to callers (ConfigTab keeps dirty state);
          // returning silently made the form show "saved" on failure.
          throw new Error(result.error || 'agent update failed')
        }
        // PERF: IPC_AGENT_UPDATE 已返回 agents + detail,无需再发 2 次 IPC
        const { agents, detail } = result as {
          success: boolean
          error?: string
          agents?: AgentListItem[]
          detail?: AgentDetail | null
        }
        if (agents) set({ agents })
        const { selectedAgentId } = get()
        if (selectedAgentId === id && detail !== undefined) {
          set({ selectedDetail: detail })
        }
        toast.success(t('toast.agent.updated'))
      } catch (err) {
        console.error('[AgentStore] Failed to update agent:', err)
        if (!businessToasted) toast.error(t('toast.agent.updateFailed'))
        throw err
      }
    },
  }
}
