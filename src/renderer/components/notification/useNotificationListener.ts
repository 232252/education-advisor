// =============================================================
// useNotificationListener — 通知中心事件监听(挂载一次)
// 数据源:
//   - agent 状态事件(经 agentStore 派生总线 subscribeStatus)
//       · error → 错误通知
//       · idle + result → 成功通知(输出摘要)
//       · idle + aborted → 中止通知
//   - cron 状态事件(cron.onStatusUpdate)
//       · error/timeout → 错误通知
//       · skipped_circuit_breaker → 警告通知
//       · success 且为 __feishu__(bitable 同步,无 agent 事件) → 成功通知
//       · agent 型任务的成功由 agent 事件覆盖,不重复通知
//   - 批完汇报(grading.onCompleted,ADR 0021): 收尾、定下任务状态、决定发不发布之后才发
//       · 有需要教师处理的卷 → 警告; 全都批好 → 成功; 没能开始批改 → 错误
//     标题文字取自 grading-completion-notification(只依赖 tr): 这个监听器在入口包里,
//     不能经它把批改页的汇报文字与判据拖进入口。
// =============================================================

import { truncateUtf16Safe } from '@shared/text-truncate'
import type { AgentStatusPayload, CronTask } from '@shared/types'
import { useEffect } from 'react'
import { tr } from '../../i18n'
import { gradingCompletionNotification } from '../../lib/grading-completion-notification'
import { getAPI } from '../../lib/ipc-client'
import { useAgentStore } from '../../stores/agent/store'
import { useGradingCompletionStore } from '../../stores/gradingCompletionStore'
import { useNotificationStore } from '../../stores/notificationStore'
import { showWebSystemNotification } from './web-notifications'

/** cron 任务名解析缓存(60s TTL,任务名变化频率低) */
const CRON_NAME_TTL_MS = 60_000
let cronNameCache: { at: number; names: Map<string, { name: string; agentId: string }> } | null =
  null

/** 测试专用: 清空 cron 名称缓存(模块级缓存跨用例残留) */
export function _resetCronNameCacheForTest(): void {
  cronNameCache = null
}

async function resolveCronTask(
  taskId: string,
): Promise<{ name: string; agentId: string } | undefined> {
  if (!cronNameCache || Date.now() - cronNameCache.at > CRON_NAME_TTL_MS) {
    try {
      const tasks: CronTask[] = await getAPI().cron.list()
      cronNameCache = {
        at: Date.now(),
        names: new Map(tasks.map((t) => [t.id, { name: t.name, agentId: t.agentId }])),
      }
    } catch (err) {
      console.warn('[Notifications] cron list failed:', err)
      cronNameCache = { at: Date.now(), names: new Map() }
    }
  }
  return cronNameCache.names.get(taskId)
}

/** 输出摘要: 去空白后截断 */
function summarize(text: string | undefined, max = 120): string | undefined {
  if (!text) return undefined
  const clean = text.replace(/\s+/g, ' ').trim()
  // batch135: 码点边界回退 — 原裸 slice(0,max) 第 120 单元恰为高代理时
  // 产出孤立代理项通知乱码(shared/text-truncate 契约,feishu 同型已修)。
  return clean.length > max ? `${truncateUtf16Safe(clean, max)}…` : clean
}

export function useNotificationListener() {
  useEffect(() => {
    const push = useNotificationStore.getState().push
    const notify = (item: Parameters<typeof push>[0]) => {
      // 应用内通知是 Electron 与 Web 的共同基线;Web 系统通知只是前台增强。
      push(item)
      showWebSystemNotification(item.title, item.message)
    }

    // ── Agent 状态事件 ──
    const unsubAgent = useAgentStore.getState().subscribeStatus((data) => {
      const payload = data as AgentStatusPayload
      if (payload.status === 'running') return
      const agent = useAgentStore.getState().agents.find((a) => a.id === payload.agentId) ?? null
      const agentName = agent?.name ?? payload.agentId

      if (payload.status === 'error') {
        notify({
          source: 'agent',
          level: 'error',
          title: tr('notif.agent.failed', { name: agentName }),
          message: payload.error || summarize(payload.output),
          target: `/agents?agent_id=${encodeURIComponent(payload.agentId)}`,
        })
        return
      }
      // status === 'idle' (执行结束)
      if (payload.aborted) {
        notify({
          source: 'agent',
          level: 'info',
          title: tr('notif.agent.aborted', { name: agentName }),
          target: `/agents?agent_id=${encodeURIComponent(payload.agentId)}`,
        })
        return
      }
      if (payload.result) {
        notify({
          source: 'agent',
          level: payload.result.status === 'success' ? 'success' : 'error',
          title: tr('notif.agent.completed', { name: agentName }),
          message: summarize(payload.result.output),
          target: `/agents?agent_id=${encodeURIComponent(payload.agentId)}`,
        })
      }
    })

    // ── Cron 状态事件 ──
    let unsubCron: (() => void) | null = null
    try {
      unsubCron = getAPI().cron.onStatusUpdate((raw) => {
        const data = raw as { taskId: string; lastStatus?: string }
        if (!data?.taskId) return
        const status = data.lastStatus
        void (async () => {
          const task = await resolveCronTask(data.taskId)
          const taskName = task?.name ?? data.taskId
          if (status === 'error' || status === 'timeout') {
            notify({
              source: 'cron',
              level: 'error',
              title: tr('notif.cron.failed', { name: taskName }),
              target: '/scheduler',
            })
          } else if (status === 'skipped_circuit_breaker') {
            notify({
              source: 'cron',
              level: 'warning',
              title: tr('notif.cron.skipped', { name: taskName }),
              message: tr('notif.cron.skippedMsg', {}),
              target: '/scheduler',
            })
          } else if (status === 'success' && task?.agentId === '__feishu__') {
            notify({
              source: 'cron',
              level: 'success',
              title: tr('notif.cron.feishuSynced', { name: taskName }),
              target: '/scheduler',
            })
          }
        })()
      })
    } catch (err) {
      console.warn('[Notifications] cron listener init failed:', err)
    }

    // ── 批完汇报 ──
    // 标题与级别按数据拼;点开直达那个任务(?task_id= 由批改页在列表拿到之后消费)
    let unsubGrading: (() => void) | null = null
    try {
      unsubGrading = getAPI().grading.onCompleted((event) => {
        if (!event?.taskId) return
        // 批改页从这里读(汇报卡 / 一键全包的结果卡 / 列表刷新),通知只是其中一路
        useGradingCompletionStore.getState().record(event)
        const { level, title, message } = gradingCompletionNotification(event)
        notify({
          source: 'grading',
          level,
          title,
          message: summarize(message),
          target: `/grading?task_id=${encodeURIComponent(event.taskId)}`,
        })
      })
    } catch (err) {
      console.warn('[Notifications] grading listener init failed:', err)
    }

    return () => {
      unsubAgent()
      unsubCron?.()
      unsubGrading?.()
    }
  }, [])
}
