// =============================================================
// useAgentStreamOutput — 手动 agent 运行的流式输出收集
// (useAgentAnalysis 与 useCommunicationScript 此前的同构骨架收敛)
//
// 收尾节奏(单点维护): runManual 的 IPC 是「已启动即 resolve」,
// 不能用固定等待——改为事件驱动: settle() 等 filter 命中的 agent
// 进入终态(idle/error)才放行,封顶 SETTLE_TIMEOUT_MS 防挂死。
// =============================================================

import { useState } from 'react'
import { t } from '../i18n'
import { useAgentStore } from '../stores/agent/store'

/** settle 的兜底封顶: 终态事件丢失(崩溃等)时不至于永久挂起 */
const SETTLE_TIMEOUT_MS = 120_000

export interface AgentStreamSession {
  /** 追加一段文本到输出(如每个 agent 的标题行) */
  append: (chunk: string) => void
  /** runManual resolve 后,等 agent 进入终态再放行。
   * batch128: 串行多 agent 须传本轮 targetAgentId — 只认该 id 的
   * 本轮事件与终态,否则上一个 agent 的陈旧 idle 会提前放行截断输出。 */
  settle: (targetAgentId?: string) => Promise<void>
  /** 结束收集并退订 */
  finish: () => void
}

interface StartSessionOptions {
  /** 只收集命中此谓词的 agent 事件(防其他 agent 串扰) */
  filter: (agentId: string) => boolean
  /** 拿到执行结果时追加的分隔行文案(如「执行完成 (123ms)」) */
  onResult?: (durationMs: number) => string
}

export function useAgentStreamOutput() {
  const [output, setOutput] = useState('')

  const resetOutput = () => setOutput('')

  const startSession = ({ filter, onResult }: StartSessionOptions): AgentStreamSession => {
    // batch122: 收集期是否已见过本轮命中事件 — settle 快照兜底只在此时
    // 生效;否则 store 里可能是上一轮的陈旧 idle,立即放行会截断本轮输出。
    // batch128: 按代理跟踪 — 串行多 agent 共用会话时,会话级 sawEvent
    // 在第二个 agent  settle 时已被第一个置真,快照查「任一命中」会拿到
    // 第一个的陈旧 idle 提前放行。改为每代理独立标记。
    const sawEventByAgent = new Set<string>()
    const unsub = useAgentStore.getState().subscribeStatus((data) => {
      if (!filter(data.agentId)) return
      sawEventByAgent.add(data.agentId)
      if (data.output) {
        setOutput((prev) => prev + data.output)
      }
      if (data.result && onResult) {
        const { durationMs } = data.result
        setOutput((prev) => prev + onResult(durationMs))
      }
      if (data.error) {
        setOutput((prev) => `${prev}\n[${t('common.error', '错误')}] ${data.error}\n`)
      }
    })
    return {
      append: (chunk: string) => setOutput((prev) => prev + chunk),
      settle: (targetAgentId?: string) =>
        new Promise<void>((resolve) => {
          let done = false
          const finish = () => {
            if (done) return
            done = true
            clearTimeout(cap)
            watchUnsub()
            resolve()
          }
          const cap = setTimeout(finish, SETTLE_TIMEOUT_MS)
          // batch128: 传了目标 id 时只认该 id 的事件/终态(串行多 agent);
          // 未传时保持 filter 语义(单 agent 消费方不变)。
          const matches = (id: string) =>
            targetAgentId !== undefined ? id === targetAgentId : filter(id)
          const watchUnsub = useAgentStore.getState().subscribeStatus((data) => {
            if (!matches(data.agentId)) return
            if (data.status === 'idle' || data.status === 'error') finish()
          })
          // 防呆: agent 极快完成时终态事件先于 settle 订阅到达,查当前状态
          // 快照,已终态则立即放行,不挂满 120s 封顶。
          // batch122: 仅收集期已见本轮事件时才承认快照 — runManual 已启动
          // 即 resolve,新一轮 running 未到达时 store 仍是上一轮 idle,
          // 无条件查快照会提前放行截断本轮输出(UI 假报已生成)。
          // batch128: 快照只查目标代理且须该代理本轮已见事件。
          const sawTarget =
            targetAgentId !== undefined
              ? sawEventByAgent.has(targetAgentId)
              : sawEventByAgent.size > 0
          if (sawTarget) {
            const current = useAgentStore.getState().agents.find((a) => matches(a.id))
            if (current && (current.status === 'idle' || current.status === 'error')) {
              finish()
            }
          }
        }),
      finish: unsub,
    }
  }

  return { output, resetOutput, startSession }
}
