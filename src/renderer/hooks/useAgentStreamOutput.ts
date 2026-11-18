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
  /** runManual resolve 后,等 agent 进入终态再放行 */
  settle: () => Promise<void>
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
    let sawEvent = false
    const unsub = useAgentStore.getState().subscribeStatus((data) => {
      if (!filter(data.agentId)) return
      sawEvent = true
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
      settle: () =>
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
          const watchUnsub = useAgentStore.getState().subscribeStatus((data) => {
            if (!filter(data.agentId)) return
            if (data.status === 'idle' || data.status === 'error') finish()
          })
          // 防呆: agent 极快完成时终态事件先于 settle 订阅到达,查当前状态
          // 快照,已终态则立即放行,不挂满 120s 封顶。
          // batch122: 仅收集期已见本轮事件时才承认快照 — runManual 已启动
          // 即 resolve,新一轮 running 未到达时 store 仍是上一轮 idle,
          // 无条件查快照会提前放行截断本轮输出(UI 假报已生成)。
          if (sawEvent) {
            const current = useAgentStore.getState().agents.find((a) => filter(a.id))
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
