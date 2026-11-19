// =============================================================
// 定时任务 IPC 处理器
// =============================================================

import * as IPC from '@shared/ipc-channels'
import type { CronTask } from '@shared/types'
import type { BrowserWindow } from 'electron'
import { agentService } from '../services/agent-service'
import { validateCronExpression } from '../services/cron/task-persistence'
import { cronService } from '../services/cron-service'
import { handleIpc } from './handle'

export function registerCronHandlers(win: BrowserWindow) {
  // 设置窗口引用，用于推送状态更新
  cronService.setMainWindow(win)

  // 启动时从磁盘恢复历史日志（P1-9 持久化日志的配套）
  cronService.loadPersistedLogs().catch((err) => {
    console.warn('[Cron] Failed to load persisted logs:', err)
  })

  // R87 BUG-1 修复：启动时从 cron.user.json 恢复用户任务
  cronService.loadUserTasks().catch((err) => {
    console.warn('[Cron] Failed to load persisted user tasks:', err)
  })

  // H-3 修复: 加 try-catch
  // F3 模式: 渲染层契约是 CronTask[],错误时返回空数组而非形状不符的对象
  handleIpc(
    IPC.IPC_CRON_LIST,
    () => cronService.listTasks(),
    () => [],
  )

  // P1-36 修复:用 Omit<CronTask, 'id'> 替代 as any,
  // 拒绝畸形数据(空对象/缺失 name/expression 等)
  // H-3 修复:增加 cron 表达式语法校验,防止无效表达式进入调度器
  // H-3 修复:校验失败返回结构化错误而非抛出
  // R151 修复: node-cron.validate() 对超长字段数(7/9 等)误返回 true,
  // 额外校验字段数为 5 或 6(标准 5 字段 + 扩展带秒 6 字段)
  // R151 修复: 校验 agentId 非空字符串,防止空 agentId 任务进入调度器
  handleIpc(IPC.IPC_CRON_ADD, async (_e, task: unknown) => {
    if (!task || typeof task !== 'object') {
      return { success: false, error: 'task must be a non-null object' }
    }
    const t = task as Record<string, unknown>
    // batch129: 纯空白名同拒 — 与 update(batch126)对称,原只查 length===0,
    // '   ' 落盘后任务列表永久空白名。
    if (typeof t.name !== 'string' || t.name.trim().length === 0) {
      return { success: false, error: 'task.name must be a non-empty string' }
    }
    if (typeof t.expression !== 'string' || t.expression.length === 0) {
      return { success: false, error: 'task.expression must be a non-empty string' }
    }
    // batch88: 字段数+语法校验收口 validateCronExpression(与恢复侧共用单一来源)
    const exprError = validateCronExpression(t.expression)
    if (exprError) {
      return { success: false, error: exprError }
    }
    // R151 修复: 校验 agentId 非空字符串(调度执行需要有效 agent)
    if (typeof t.agentId !== 'string' || t.agentId.length === 0) {
      return { success: false, error: 'task.agentId must be a non-empty string' }
    }
    // R155 修复: 校验 agentId 实际存在,防止引用不存在 agent 的任务进入调度器
    if (!agentService.hasAgent(t.agentId)) {
      return {
        success: false,
        error: `task.agentId "${t.agentId}" 不存在,请使用 agent.list 查看可用 agent`,
      }
    }
    // batch121: 与 update(batch116)对称 — enabled:'false' truthy 字符串
    // 直落盘持续调度;prompt 非字符串喂给 agentRunner 异常。缺省允许
    // (服务层默认 enabled=true/prompt 回退泛化提示)。
    if ('enabled' in t && t.enabled !== undefined && typeof t.enabled !== 'boolean') {
      return { success: false, error: 'task.enabled 必须是布尔值' }
    }
    if ('prompt' in t && t.prompt !== undefined && typeof t.prompt !== 'string') {
      return { success: false, error: 'task.prompt 必须是字符串' }
    }
    const id = cronService.addTask(task as Omit<CronTask, 'id'>)
    return { success: true, id }
  })

  // P1-37 修复:用 Partial<CronTask> 替代 as any,
  // 过滤 patch 中 id 等不可变字段
  // H-3 修复:update 中若包含 expression,也需校验
  // H-3 修复:校验失败/service 调用返回结构化错误而非抛出
  handleIpc(
    IPC.IPC_CRON_UPDATE,
    async (_e, id: string, patch: unknown) => {
      if (!patch || typeof patch !== 'object') {
        return { success: false, error: 'patch must be a non-null object' }
      }
      // 排除 id 字段,防止 id 被篡改
      const { id: _ignored, ...safePatch } = patch as Record<string, unknown>
      // batch76: expression 存在即校验 — 原 length>0 守卫跳过空串,
      // scheduleCronJob 对 '' validate 失败静默 return 不注册 job 但报成功,
      // 任务 enabled=true 却永不触发(静默停摆)。空串明确拒绝。
      if ('expression' in safePatch) {
        // batch93: 非字符串表达式必须在此拒绝 — service.updateTask 先
        // unschedule 再 Object.assign 再 schedule,node-cron validate 对
        // 非字符串直接 throw,任务已被毁(enabled=true 永不调度+脏值落盘
        // 重启恢复侧校验失败静默丢弃)。
        if (typeof safePatch.expression !== 'string') {
          return { success: false, error: 'expression 必须是字符串(cron 表达式)' }
        }
        if (safePatch.expression.trim().length === 0) {
          return { success: false, error: 'expression 不能为空(清空表达式会让任务停摆)' }
        }
        // batch88: 字段数+语法校验收口 validateCronExpression(同 add/恢复)
        const exprError = validateCronExpression(safePatch.expression)
        if (exprError) {
          return { success: false, error: exprError }
        }
      }
      // batch116: enabled/name/prompt 类型校验 — 原任意类型经 Object.assign
      // 入库,'false' 字符串 truthy 持续调度、number 名称渲染崩溃。
      if ('enabled' in safePatch && typeof safePatch.enabled !== 'boolean') {
        return { success: false, error: 'enabled 必须是布尔值' }
      }
      if ('name' in safePatch && typeof safePatch.name !== 'string') {
        return { success: false, error: 'name 必须是字符串' }
      }
      // batch126: 空名/纯空白拒绝 — 与 add 对称,原只查类型,空名经
      // Object.assign 落盘永久存活 UI 空白。
      if (
        'name' in safePatch &&
        typeof safePatch.name === 'string' &&
        safePatch.name.trim().length === 0
      ) {
        return { success: false, error: 'name 不能为空' }
      }
      if ('prompt' in safePatch && typeof safePatch.prompt !== 'string') {
        return { success: false, error: 'prompt 必须是字符串' }
      }
      // R151 修复: update 中若包含 agentId,也需校验非空
      if (
        'agentId' in safePatch &&
        (typeof safePatch.agentId !== 'string' || safePatch.agentId.length === 0)
      ) {
        return { success: false, error: 'agentId must be a non-empty string' }
      }
      // R155 修复: update 中若包含 agentId,也需校验存在性
      if (
        'agentId' in safePatch &&
        typeof safePatch.agentId === 'string' &&
        safePatch.agentId.length > 0 &&
        !agentService.hasAgent(safePatch.agentId)
      ) {
        return { success: false, error: `agentId "${safePatch.agentId}" 不存在` }
      }
      return cronService.updateTask(id, safePatch as Partial<CronTask>)
    },
    {
      label: (id: string) => `cron:update failed for "${id}"`,
    },
  )

  // H-3 修复: 加 try-catch
  handleIpc(IPC.IPC_CRON_REMOVE, (_e, id: string) => cronService.removeTask(id), {
    label: (id: string) => `cron:remove failed for "${id}"`,
  })

  // H-3 修复: 加 try-catch
  handleIpc(
    IPC.IPC_CRON_TOGGLE,
    (_e, id: string, enabled: boolean) => {
      // batch116: 非布尔拒绝 — 字符串 'false' truthy 会把任务启用并落盘
      // 脏值,scheduler-binding 只判 !task.enabled 持续调度。
      if (typeof enabled !== 'boolean') {
        return { success: false, error: 'enabled 必须是布尔值' }
      }
      return cronService.toggleTask(id, enabled)
    },
    {
      label: (id: string) => `cron:toggle failed for "${id}"`,
    },
  )

  // P1-38 修复:await runNow() 并捕获错误,避免误导前端
  // R3 修复: 不存在的 task 应返回 failure,而非 "Task execution completed"
  handleIpc(
    IPC.IPC_CRON_RUN_NOW,
    async (_e, id: string) => {
      // 先检查任务是否存在,executeTask 对不存在 id 静默 return 会导致误导性 "completed" 消息
      const exists = cronService.listTasks().some((t) => t.id === id)
      if (!exists) {
        return { success: false, message: `Task not found: ${id}` }
      }
      const outcome = await cronService.runNow(id)
      // batch129: 撞 per-task 锁被跳过时不得按上一次 lastStatus 冒充执行结果
      // (上次成功误报 completed/上次失败误报 failed,实际本次未执行)。
      if (outcome === 'skipped') {
        return { success: true, message: 'Task skipped (already running)' }
      }
      // batch76: 按执行结果映射信封 — executeCronTask 把失败吞为 lastStatus='error'
      // 不抛错,原无条件 success:true 致前端信封检查永真,教师手动跑失败任务无提示。
      const after = cronService.listTasks().find((t) => t.id === id)
      if (after?.lastStatus === 'error') {
        return { success: false, message: 'Task execution failed' }
      }
      return { success: true, message: 'Task execution completed' }
    },
    {
      onError: (msg) => ({ success: false, message: msg }),
      label: (id: string) => `cron:run-now failed for "${id}"`,
    },
  )

  // H-3 修复: 加 try-catch
  // F3 修复: catch 返回 [](renderer 契约是 CronLogEntry[]),此前的 {success:false,...} 对象与类型不符
  handleIpc(IPC.IPC_CRON_GET_LOGS, (_e, taskId?: string) => cronService.getLogs(taskId), {
    onError: () => [],
    label: (taskId?: string) => `cron:get-logs failed for "${taskId ?? 'all'}"`,
  })

  console.log('[IPC] Cron handlers registered')
}
