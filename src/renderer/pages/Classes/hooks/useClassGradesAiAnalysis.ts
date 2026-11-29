// =============================================================
// useClassGradesAiAnalysis — run academic (or first enabled) agent
// with a prefilled class-grades aggregate prompt. Reuses
// useAgentStreamOutput + agent.runManual (same path as student AI).
//
// batch258:Agent 列表拉不下来要说实话。以前 list 失败落成 `agents = []` + ready —— 与「真的没有
// 启用的 agent」长得一样,面板劝教师去 Agent 页启用学业分析师,而那边明明是启用的。
// 现在 agentsError 带原因、面板给重试;返回的不是列表也算失败,不静默当空。
// =============================================================

import type { AgentListItem } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAgentStreamOutput } from '../../../hooks/useAgentStreamOutput'
import { useAutoDismiss } from '../../../hooks/useAutoDismiss'
import { useMountedRef } from '../../../hooks/useMountedRef'
import { tr, useT } from '../../../i18n'
import { errText, getAPI } from '../../../lib/ipc-client'
import {
  buildClassGradesAiPrompt,
  type ClassGradesAiPromptInput,
  pickClassGradesAiAgentId,
} from '../lib/class-grades-ai-prompt'

export function useClassGradesAiAnalysis() {
  const { t } = useT()
  const mountedRef = useMountedRef()
  const [agents, setAgents] = useState<AgentListItem[]>([])
  const [agentsReady, setAgentsReady] = useState(false)
  // 列表加载失败的原因;非 null 时面板显示它并给重试,不劝人去启用
  const [agentsError, setAgentsError] = useState<string | null>(null)
  // 加载代数:重试后晚到的旧结果(成功或失败)不得覆盖新的
  const loadSeqRef = useRef(0)
  const [running, setRunning] = useState(false)
  const { output, resetOutput, startSession } = useAgentStreamOutput()
  const [message, setMessage] = useState('')
  const setMessageAuto = useAutoDismiss<string>(setMessage, '')
  const [lastAgentId, setLastAgentId] = useState<string | null>(null)

  const loadAgents = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setAgentsReady(false)
    setAgentsError(null)
    let outcome: { list: AgentListItem[] } | { error: string }
    try {
      const list = await getAPI().agent.list()
      // 形状不对也算失败:静默当空会把「接口坏了」说成「没有 agent」
      if (!Array.isArray(list)) throw new Error(tr('page.classes.grades.ai.agentsBadShape', {}))
      outcome = { list }
    } catch (err) {
      outcome = { error: errText(err) }
    }
    if (seq !== loadSeqRef.current || !mountedRef.current) return
    if ('error' in outcome) {
      setAgents([])
      setAgentsError(outcome.error)
    } else {
      setAgents(outcome.list)
    }
    setAgentsReady(true)
  }, [mountedRef])

  useEffect(() => {
    void loadAgents()
  }, [loadAgents])

  const agentId = pickClassGradesAiAgentId(agents)
  const agentMeta = agents.find((a) => a.id === agentId) ?? null

  const run = useCallback(
    async (input: ClassGradesAiPromptInput) => {
      if (agentsError) {
        setMessageAuto(tr('page.classes.grades.ai.agentsLoadFailed', { error: agentsError }))
        return
      }
      if (!agentId) {
        setMessageAuto(
          t('page.classes.grades.ai.noAgent', '没有可用的 Agent，请先在「Agent」页启用学业分析师'),
        )
        return
      }
      const prompt = buildClassGradesAiPrompt(input)
      setRunning(true)
      resetOutput()
      setLastAgentId(agentId)
      const session = startSession({
        filter: (id) => id === agentId,
        onResult: (durationMs) =>
          `\n\n--- ${t('page.students.ai.executed', '执行完成')} (${durationMs}ms) ---\n`,
      })
      try {
        const res = await getAPI().agent.runManual(agentId, prompt)
        // 防呆: {success:false} 前置校验失败不 reject 也无事件 → settle 挂满
        // 封顶。显式抛错走 catch 收尾(与 ChatPage 同型)。
        if (res && typeof res === 'object' && 'success' in res && !res.success) {
          throw new Error(res.message || t('page.classes.grades.ai.runFailed', 'Agent 启动失败'))
        }
        await session.settle()
        if (mountedRef.current) {
          setMessageAuto(t('page.classes.grades.ai.done', '班级 AI 分析完成'))
        }
      } catch (err) {
        if (mountedRef.current) {
          setMessageAuto(`${t('page.classes.grades.ai.failed', '分析失败')}: ${errText(err)}`)
        }
      } finally {
        session.finish()
        if (mountedRef.current) setRunning(false)
      }
    },
    [agentId, agentsError, mountedRef, resetOutput, setMessageAuto, startSession, t],
  )

  const clear = useCallback(() => {
    resetOutput()
    setMessage('')
  }, [resetOutput])

  return {
    agentsReady,
    agentsError,
    reloadAgents: loadAgents,
    agentId,
    agentName: agentMeta?.name ?? agentId,
    running,
    output,
    message,
    lastAgentId,
    run,
    clear,
  }
}
