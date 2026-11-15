// =============================================================
// useCommunicationScript — 家校沟通话术生成 hook
// 按场景×语气构建 prompt,调用所选 Agent 生成话术;
// 流式输出经 agentStore 派生订阅收集,agentId 过滤防串扰。
// =============================================================

import type { AgentListItem, EAAHistoryEvent, EAAStudent, StudentProfileData } from '@shared/types'
import { useState } from 'react'
import { useAgentStreamOutput } from '../../../hooks/useAgentStreamOutput'
import { useAutoDismiss } from '../../../hooks/useAutoDismiss'
import { useMountedRef } from '../../../hooks/useMountedRef'
import { useT } from '../../../i18n'
import { errText, getAPI } from '../../../lib/ipc-client'
import { buildCommunicationPrompt, type CommScenario, type CommTone } from '../lib/home-school'

export function useCommunicationScript(
  student: EAAStudent,
  events: EAAHistoryEvent[],
  profileData: StudentProfileData,
  agents: AgentListItem[],
) {
  const { t } = useT()
  const mountedRef = useMountedRef()
  const [running, setRunning] = useState(false)
  const { output, resetOutput, startSession } = useAgentStreamOutput()
  const [message, setMessage] = useState('')
  const setMessageAuto = useAutoDismiss<string>(setMessage, '')
  const [agentId, setAgentId] = useState<string>('')
  const [scenario, setScenario] = useState<CommScenario>('phone')
  const [tone, setTone] = useState<CommTone>('praise')
  const [generatedAt, setGeneratedAt] = useState<number | null>(null)

  // 默认选中第一个启用的 agent
  const effectiveAgentId =
    agentId && agents.some((a) => a.id === agentId)
      ? agentId
      : (agents.find((a) => a.enabled)?.id ?? '')

  const generate = async () => {
    if (!effectiveAgentId) {
      setMessageAuto(t('page.students.comm.noAgentHint', '没有可用的 Agent，请先在「Agent」页启用'))
      return
    }
    const prompt = buildCommunicationPrompt({ student, events, profileData }, scenario, tone)
    setRunning(true)
    resetOutput()

    // 订阅/收集/收尾节奏的实现收敛在 useAgentStreamOutput
    const session = startSession({ filter: (id) => id === effectiveAgentId })

    try {
      const res = await getAPI().agent.runManual(effectiveAgentId, prompt)
      // 防呆: {success:false} 前置校验失败不 reject 也无事件 → settle 挂满
      // 封顶。显式抛错走 catch 收尾(与 ChatPage 同型)。
      if (res && typeof res === 'object' && 'success' in res && !res.success) {
        throw new Error(res.message || t('page.students.comm.runFailed', 'Agent 启动失败'))
      }
      // 等待流式输出收尾
      await session.settle()
      if (mountedRef.current) {
        setGeneratedAt(Date.now())
        setMessageAuto(t('page.students.comm.generated', '话术已生成'))
      }
    } catch (err) {
      if (mountedRef.current)
        setMessageAuto(`${t('page.students.comm.generateFailed', '生成失败')}: ${errText(err)}`)
    } finally {
      session.finish()
      if (mountedRef.current) setRunning(false)
    }
  }

  return {
    scenario,
    setScenario,
    tone,
    setTone,
    agentId: effectiveAgentId,
    setAgentId,
    running,
    output,
    message,
    generatedAt,
    generate,
  }
}
