// =============================================================
// useAgentsData — Agent 列表数据加载与 store 订阅
// =============================================================

import { useLocateTarget } from '../../../hooks/useLocateTarget'
import { useAgentStore } from '../../../stores/agent/store'

export function useAgentsData() {
  // OPT-2: 使用独立 selector 避免整个 store 订阅,防止流式输出时每 token 触发全页重渲染
  // PERF: liveOutput/liveToolCalls/isRunning 不在主页面订阅,RunTab 内部直接订阅
  //       避免流式输出触发整个 AgentsPage 重渲染
  const agents = useAgentStore((s) => s.agents)
  const loading = useAgentStore((s) => s.loading)
  const selectedAgentId = useAgentStore((s) => s.selectedAgentId)
  const selectedDetail = useAgentStore((s) => s.selectedDetail)
  const detailLoading = useAgentStore((s) => s.detailLoading)
  // actions 引用稳定,无需细粒度 selector
  const fetchAgents = useAgentStore((s) => s.fetchAgents)
  const toggleAgent = useAgentStore((s) => s.toggleAgent)
  const updateAgent = useAgentStore((s) => s.updateAgent)
  const selectAgent = useAgentStore((s) => s.selectAgent)
  const runAgent = useAgentStore((s) => s.runAgent)
  const abortAgent = useAgentStore((s) => s.abortAgent)
  const saveSoul = useAgentStore((s) => s.saveSoul)
  const saveRules = useAgentStore((s) => s.saveRules)

  // 初始加载由 App 级 bootstrap 负责(见 App.tsx);fetchAgents 仅供刷新按钮等手动触发

  // 全局搜索(Ctrl+K)与通知的跳转: agents 加载完成后按 agent_id 自动选中。
  // store 没有「成功拿到过」的标志:列表非空即算拿到了;还是空的就先把参数留着
  // (batch262:拉取失败后也是空列表,以前这时把参数清掉,刷新拿到列表也不会再选中)
  useLocateTarget({
    param: 'agent_id',
    loading,
    ready: agents.length > 0,
    items: agents,
    match: (agent, targetId) => agent.id === targetId,
    onLocate: (agent) => {
      void selectAgent(agent.id)
    },
  })

  return {
    agents,
    loading,
    selectedAgentId,
    selectedDetail,
    detailLoading,
    fetchAgents,
    toggleAgent,
    updateAgent,
    selectAgent,
    runAgent,
    abortAgent,
    saveSoul,
    saveRules,
  }
}
