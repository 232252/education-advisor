// =============================================================
// Cron 用户任务持久化 (cron.user.json 加载/保存) + agent schedule 任务转换
// 从 cron-service.ts 抽出,逻辑零修改(逐行对照搬迁)
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { validateCronExpression as sharedValidateCronExpression } from '@shared/cron-validate'
import type { CronTask } from '@shared/types'
import cron from 'node-cron'
import { atomicWrite } from '../../utils/atomic-write'
import { log } from '../../utils/logger'

/**
 * 判断是否为用户任务（非系统任务）。
 * 系统任务: agent-schedule-*、feishu-bitable-sync、auto-backup。
 * batch87: auto-backup 原漏排除 — shutdown 落盘 cron.user.json 后,
 * 重启 restore 经 addTask 生成 task-* 克隆(agentId __backup__),
 * 每日双备份且占用户配额;与 auto-backup-task「不落盘」注释对齐。
 * 恢复侧同一判定,旧版误存条目一并跳过。
 */
export function isUserTask(id: string): boolean {
  return !id.startsWith('agent-schedule-') && id !== 'feishu-bitable-sync' && id !== 'auto-backup'
}

/**
 * batch88: cron 表达式合法性单一来源(IPC add/update 与恢复共用口径)。
 * batch91: 结构校验收口 shared/cron-validate(与渲染端同口径,宏 + 5/6 字段;
 * 原本地实现拒宏而渲染端放行,双端漂移)。node-cron.validate 保留为交叉闸。
 * 返回错误文案;合法返回 null。
 * R151: node-cron.validate 对 7+ 字段误返回 true,shared 已先卡字段数 5/6。
 */
export function validateCronExpression(expression: unknown): string | null {
  const structError = sharedValidateCronExpression(expression)
  if (structError) return structError
  if (!cron.validate(expression as string)) {
    return `expression "${expression}" 不是合法的 cron 表达式`
  }
  return null
}

/** restoreUserTasksFile 所需的宿主能力(由 CronService 注入,保持薄委托) */
interface UserTasksRestoreCtx {
  /** 经宿主 addTask 重建(重新生成 id 并走调度/落盘逻辑) */
  addTask(task: Omit<CronTask, 'id'>): string
  /** 重建后按 newId 回填 lastRunAt/lastStatus */
  tasks: Map<string, CronTask>
}

/**
 * R87 BUG-1 修复：启动时从 cron.user.json 恢复用户任务。
 * 仅恢复用户创建的任务（系统任务由 registerBitableSync / syncAgentSchedules 重建）。
 */
export async function restoreUserTasksFile(
  filePath: string,
  ctx: UserTasksRestoreCtx,
): Promise<void> {
  const persisted = await readUserTasksFile(filePath)
  if (!persisted) return
  let restored = 0
  for (const task of persisted) {
    if (!task || typeof task.id !== 'string' || !isUserTask(task.id)) continue
    // batch88: 恢复侧校验表达式(与 IPC add 同口径) — 手改/损坏的
    // cron.user.json 坏表达式任务原样恢复后 enabled=true 但
    // scheduleCronJob validate 失败静默不注册,列表显示启用却永不触发。
    const exprError = validateCronExpression(task.expression)
    if (exprError) {
      log('warn', 'cron', `跳过恢复任务 "${task.name ?? task.id}": ${exprError}`)
      continue
    }
    // batch123: 与 IPC add(batch121)对称的字段类型守卫 — 手改/损坏的
    // cron.user.json 中 agentId:123/enabled:'false'(truthy)/name 非字符串
    // 原样恢复调度,每次触发报错或 UI 渲染 undefined。
    if (
      typeof task.name !== 'string' ||
      typeof task.agentId !== 'string' ||
      task.agentId.length === 0 ||
      (task.prompt !== undefined && typeof task.prompt !== 'string') ||
      (task.enabled !== undefined && typeof task.enabled !== 'boolean')
    ) {
      log('warn', 'cron', `跳过恢复任务 "${task.id}": 字段类型非法(name/agentId/prompt/enabled)`)
      continue
    }
    // 不直接复用旧 id，避免与当前会话冲突；用 addTask 重新生成 id
    // 但保留 expression/name/agentId/prompt/enabled/modelTier 等业务字段
    try {
      const newId = ctx.addTask({
        name: task.name,
        agentId: task.agentId,
        expression: task.expression,
        prompt: task.prompt,
        enabled: task.enabled ?? true,
        modelTier: task.modelTier,
      })
      // 恢复 lastRunAt/lastStatus（如果存在）
      // batch136: 类型守卫 — lastRunAt 字符串/NaN 时 compensateMissedExecution
      // 的 >= 恒 false,已覆盖槽位仍补跑重复消耗额度;lastStatus 非法值污染
      // 熔断/展示。非有限/非法值丢弃不回填(batch123 守卫独漏这两项)。
      const validStatuses = new Set([
        'success',
        'error',
        'timeout',
        'skipped',
        'skipped_concurrent_limit',
        'skipped_circuit_breaker',
        'pending',
      ])
      if (task.lastRunAt || task.lastStatus) {
        const t = ctx.tasks.get(newId)
        if (t) {
          if (typeof task.lastRunAt === 'number' && Number.isFinite(task.lastRunAt)) {
            t.lastRunAt = task.lastRunAt
          }
          if (typeof task.lastStatus === 'string' && validStatuses.has(task.lastStatus)) {
            t.lastStatus = task.lastStatus as CronTask['lastStatus']
          }
        }
      }
      restored++
    } catch (err) {
      log('warn', 'cron', `恢复任务 "${task.name}" 失败: ${err}`)
    }
  }
  log('info', 'cron', `cron.user.json 恢复了 ${restored} 个用户任务`)
}

/**
 * 读取 cron.user.json 中持久化的用户任务(原始数组)。
 * 文件不存在(首次启动或旧版本)或格式错误时返回 null,由调用方跳过恢复。
 */
async function readUserTasksFile(filePath: string): Promise<CronTask[] | null> {
  try {
    await fsp.access(filePath, fs.constants.F_OK)
  } catch {
    // 文件不存在（首次启动或旧版本），无需恢复
    return null
  }
  try {
    const content = await fsp.readFile(filePath, 'utf-8')
    const parsed = JSON.parse(content) as { tasks?: CronTask[] }
    if (!parsed || !Array.isArray(parsed.tasks)) {
      log('warn', 'cron', 'cron.user.json 格式错误，跳过恢复')
      return null
    }
    return parsed.tasks
  } catch (err) {
    console.warn('[CronService] Failed to load persisted user tasks:', err)
    return null
  }
}

/**
 * 将用户任务持久化到 cron.user.json (R87 BUG-1 修复)。
 * 原子写走 atomicWrite 唯一权威实现(同样的 tmp+fsync+rename 策略,另带重试)。
 */
export async function persistUserTasksFile(filePath: string, tasks: CronTask[]): Promise<void> {
  try {
    await atomicWrite(filePath, JSON.stringify({ tasks, savedAt: Date.now() }, null, 2))
  } catch (err) {
    console.error('[CronService] Failed to persist user tasks:', err)
  }
}

// -------------------------------------------------------------
// agent schedule → cron 任务转换(syncAgentSchedules 下沉)
// -------------------------------------------------------------

/** syncAgentSchedules 的入参(与 CronService 公共方法签名保持一致) */
interface AgentScheduleInput {
  id: string
  name: string
  schedule: string[]
  /** 与 schedule 平行的任务提示词(缺省项回退泛化提示) */
  schedulePrompts?: Array<string | undefined>
  modelTier: 'high_quality' | 'low_cost'
}

/** syncAgentScheduleTasks 所需的宿主能力(由 CronService 注入,保持薄委托) */
interface AgentScheduleSyncCtx {
  /** 任务表(直接清理/重建 agent-schedule-* 系统任务) */
  tasks: Map<string, CronTask>
  schedule(id: string, task: CronTask): void
  unschedule(id: string): void
  /**
   * 自动任务的启用覆盖(教师在调度中心关掉的项)。
   * 重建时必须保留,否则每次 agent 配置同步都会把开关打回 true。
   */
  enabledOverrides?: Map<string, boolean>
  /**
   * 教师在调度中心删除的自动任务 id。
   * 重建时跳过,否则 sync 会立刻把刚删的 agent-schedule-* 加回来。
   */
  deletedOverrides?: Set<string>
}

export interface ScheduleOverridesState {
  enabled: Map<string, boolean>
  deleted: Set<string>
}

function emptyScheduleOverrides(): ScheduleOverridesState {
  return { enabled: new Map(), deleted: new Set() }
}

/** 读取 cron.schedule-overrides.json: enabled + deleted(agent-schedule-*) */
export async function readScheduleOverridesFile(filePath: string): Promise<ScheduleOverridesState> {
  try {
    await fsp.access(filePath, fs.constants.F_OK)
    return parseScheduleOverrides(await fsp.readFile(filePath, 'utf-8'))
  } catch {
    return emptyScheduleOverrides()
  }
}

/** 启动期同步读取(agent schedule 重建早于 loadUserTasks) */
export function readScheduleOverridesFileSync(filePath: string): ScheduleOverridesState {
  try {
    if (!fs.existsSync(filePath)) return emptyScheduleOverrides()
    return parseScheduleOverrides(fs.readFileSync(filePath, 'utf-8'))
  } catch {
    return emptyScheduleOverrides()
  }
}

function parseScheduleOverrides(raw: string): ScheduleOverridesState {
  const out = emptyScheduleOverrides()
  try {
    const parsed = JSON.parse(raw) as {
      enabled?: Record<string, boolean>
      deleted?: string[] | Record<string, boolean>
    }
    if (parsed?.enabled && typeof parsed.enabled === 'object') {
      for (const [id, enabled] of Object.entries(parsed.enabled)) {
        if (id.startsWith('agent-schedule-') && typeof enabled === 'boolean') {
          out.enabled.set(id, enabled)
        }
      }
    }
    if (Array.isArray(parsed?.deleted)) {
      for (const id of parsed.deleted) {
        if (typeof id === 'string' && id.startsWith('agent-schedule-')) out.deleted.add(id)
      }
    } else if (parsed?.deleted && typeof parsed.deleted === 'object') {
      for (const [id, flag] of Object.entries(parsed.deleted)) {
        if (id.startsWith('agent-schedule-') && flag) out.deleted.add(id)
      }
    }
  } catch (err) {
    log('warn', 'cron', `读取 schedule overrides 失败: ${err}`)
  }
  return out
}

/** 将自动任务启用/删除覆盖落盘 */
export async function persistScheduleOverridesFile(
  filePath: string,
  enabled: Map<string, boolean>,
  deleted: Set<string> = new Set(),
): Promise<void> {
  const obj: Record<string, boolean> = {}
  for (const [id, value] of enabled) {
    if (id.startsWith('agent-schedule-')) obj[id] = value
  }
  const deletedList = [...deleted].filter((id) => id.startsWith('agent-schedule-')).sort()
  try {
    await atomicWrite(
      filePath,
      JSON.stringify({ enabled: obj, deleted: deletedList, savedAt: Date.now() }, null, 2),
    )
  } catch (err) {
    console.error('[CronService] Failed to persist schedule overrides:', err)
  }
}

/** 为 Agent 的 schedule 字段重建 cron 任务(agents → tasks 纯转换):
 *  清理既有 agent-schedule-* 前缀任务后按当前 agents 重建,
 *  返回 agentId → cron taskIds 映射,供 AgentService 聚合 nextRunAt(P1-1) */
export function syncAgentScheduleTasks(
  agents: AgentScheduleInput[],
  ctx: AgentScheduleSyncCtx,
): Map<string, string[]> {
  const mapping: Map<string, string[]> = new Map()

  // 磁盘覆盖打底,内存中当前 enabled 覆盖(会话内刚关掉的优先于尚未落盘的文件)
  const prevEnabled = new Map<string, boolean>(ctx.enabledOverrides ?? [])
  for (const [id, task] of ctx.tasks) {
    if (id.startsWith('agent-schedule-')) prevEnabled.set(id, task.enabled)
  }
  const deleted = ctx.deletedOverrides ?? new Set<string>()

  // 清理已有的 agent-schedule-* 前缀任务
  for (const [id] of ctx.tasks) {
    if (id.startsWith('agent-schedule-')) {
      ctx.unschedule(id)
      ctx.tasks.delete(id)
    }
  }

  for (const agent of agents) {
    const taskIds: string[] = []
    for (let i = 0; i < agent.schedule.length; i++) {
      const expression = agent.schedule[i]
      // batch114: 与用户 IPC 同口径走 shared 结构校验(5/6 字段+倒序区间) —
      // 原裸 cron.validate 对 7+ 字段误返回 true(R151),agent YAML 绕过闸。
      if (validateCronExpression(expression) !== null) continue

      const id = `agent-schedule-${agent.id}-${i}`
      // 调度中心删除过的自动任务: 跳过重建,避免删了又被 sync 加回
      if (deleted.has(id)) continue

      const task: CronTask = {
        id,
        name: `${agent.name} 定时任务 ${i + 1}`,
        agentId: agent.id,
        expression,
        // 携带 yaml 中该条目的具体指令;未配置时回退泛化提示
        // (泛化提示下 agent 只能靠 SOUL 自猜任务意图)
        prompt: agent.schedulePrompts?.[i] ?? `执行 ${agent.name} 的定时任务`,
        enabled: prevEnabled.get(id) ?? true,
        modelTier: agent.modelTier,
      }
      ctx.tasks.set(id, task)
      ctx.schedule(id, task)
      taskIds.push(id)
    }
    if (taskIds.length > 0) {
      mapping.set(agent.id, taskIds)
    }
  }
  return mapping
}
