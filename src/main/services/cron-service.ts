// =============================================================
// Cron Service — 定时任务调度器（编排层，通过 node-cron 驱动 Agent 定时执行）
// 历史: P1-8 nextRunAt / P1-9 日志异步落盘 / P1-10 取消清理 / R87 cron.user.json 持久化
// 重构: 领域逻辑拆分到 ./cron/ 子模块,本文件保留 CRUD 与执行编排:
//   schedule-validation(表达式校验) task-persistence(用户任务+agent schedule)
//   execution(熔断+日志+结果记录) bitable-sync(飞书同步) scheduler-binding(调度绑定)
//   task-executor(executeTask 执行流程: 熔断检查/per-task 锁/路由/结果记录)
// =============================================================

import path from 'node:path'
import * as IPC from '@shared/ipc-channels'
import type { AgentExecution, CronLogEntry, CronTask } from '@shared/types'
import { app, type BrowserWindow } from 'electron'
import type { ScheduledTask } from 'node-cron'
import { sendToRenderer } from '../ipc/broadcast'
import { registerAutoBackupTask } from './cron/auto-backup-task'
import { executeBitableSyncOnce, registerBitableSyncTask } from './cron/bitable-sync'
import {
  CircuitBreakerRegistry,
  type CronLogBufferState,
  flushLogBuffer,
  pushLogEntry,
  readCronLogFile,
} from './cron/execution'
import {
  type SchedulerBindingState,
  scheduleCronJob,
  unscheduleCronJob,
} from './cron/scheduler-binding'
import { type AgentRunnerFn, executeCronTask } from './cron/task-executor'
import {
  isUserTask,
  persistScheduleOverridesFile,
  persistUserTasksFile,
  readScheduleOverridesFile,
  readScheduleOverridesFileSync,
  restoreUserTasksFile,
  syncAgentScheduleTasks,
} from './cron/task-persistence'
import { cronWritesSuspended } from './cron/write-gate'

// isTooAggressiveCron 已拆到 ./cron/schedule-validation,此处 re-export 保持既有导入契约
export { isTooAggressiveCron } from './cron/schedule-validation'

class CronService {
  private static readonly MAX_USER_TASKS = 100

  private tasks: Map<string, CronTask> = new Map()
  private scheduledJobs: Map<string, ScheduledTask> = new Map()
  /** 下次执行时间 ISO 字符串 */
  private nextRunAt: Map<string, string> = new Map()
  private logs: CronLogEntry[] = []
  /** 持久化日志路径（追加写入避免频繁重写） */
  private logFilePath: string
  /** 用户任务持久化路径（R87 BUG-1 修复：补齐 cron.user.json 持久化） */
  private userTasksFilePath: string
  /** 自动任务启用覆盖(agent-schedule-* 在 yaml 同步时会被重建,必须单独记住教师关掉的项) */
  private scheduleOverridesFilePath: string
  private scheduleOverrides: Map<string, boolean> = new Map()
  /** 调度中心删除的自动任务(sync 时跳过,否则删了又被 agent schedule 重建) */
  private scheduleDeleted: Set<string> = new Set()
  private scheduleOverridesWriteTimer: NodeJS.Timeout | null = null
  /** 日志写入节流 */
  private logWriteTimer: NodeJS.Timeout | null = null
  /** 待写入的日志缓冲(经 logBufferState 视图由 ./cron/execution.ts 读写;测试直接戳实例字段) */
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: 测试直接读写实例 logBuffer(tests/main/cron-service-flush-retry.test.ts),静态分析看不到该访问路径
  private logBuffer: CronLogEntry[] = []
  /** 用户任务写入节流（避免 addTask 高频调用时每次都落盘） */
  private userTasksWriteTimer: NodeJS.Timeout | null = null
  private mainWindow: BrowserWindow | null = null
  /** H-2.3 修复: per-task 执行锁,防止 runNow 与 cron 定时同时触发同一任务造成竞态 */
  private runningTasks: Set<string> = new Set()
  /** circuit-breaker 状态机(见 ./cron/execution.ts) */
  private circuitBreaker = new CircuitBreakerRegistry()

  /** 延迟注入，避免循环依赖 */
  private agentRunner: AgentRunnerFn | null = null

  constructor() {
    this.logFilePath = path.join(app.getPath('userData'), 'cron-logs.jsonl')
    this.userTasksFilePath = path.join(app.getPath('userData'), 'cron.user.json')
    this.scheduleOverridesFilePath = path.join(
      app.getPath('userData'),
      'cron.schedule-overrides.json',
    )
    // 同步预读覆盖: agentService.init 会立刻 syncSchedules,不能等 loadUserTasks 的 async
    const bootOverrides = readScheduleOverridesFileSync(this.scheduleOverridesFilePath)
    this.scheduleOverrides = bootOverrides.enabled
    this.scheduleDeleted = bootOverrides.deleted
  }

  /** 日志缓冲状态视图:字段本体留在实例上(测试直接戳实例 logBuffer 的访问路径),
   *  ./cron/execution.ts 模块函数经此读写同一份字段 */
  private get logBufferState(): CronLogBufferState {
    return this as unknown as CronLogBufferState
  }

  /** R87 BUG-1 修复：启动时从 cron.user.json 恢复用户任务（恢复逻辑见 ./cron/task-persistence.ts） */
  async loadUserTasks(): Promise<void> {
    const overrides = await readScheduleOverridesFile(this.scheduleOverridesFilePath)
    this.scheduleOverrides = overrides.enabled
    this.scheduleDeleted = overrides.deleted
    await restoreUserTasksFile(this.userTasksFilePath, {
      addTask: (t) => this.addTask(t),
      tasks: this.tasks,
    })
  }

  /**
   * batch96: 备份恢复后从磁盘重载用户任务(settings batch60 同型)。
   * restoreFromZip 替换 cron.user.json 后内存仍持旧任务:任何 toggle/add
   * 或退出 flush 都会把旧任务写回覆盖恢复值,旧定时器还继续触发。
   * 清挂起写盘 → 清旧用户任务(含调度/nextRunAt/熔断态) → 按盘重建。
   * 系统任务(agent-schedule 前缀、bitable、auto-backup)不动,由各自 sync 重建。
   */
  async reloadUserTasksFromDisk(): Promise<void> {
    if (this.userTasksWriteTimer) {
      clearTimeout(this.userTasksWriteTimer)
      this.userTasksWriteTimer = null
    }
    for (const [id] of this.tasks) {
      if (!isUserTask(id)) continue
      this.unschedule(id)
      this.tasks.delete(id)
      this.nextRunAt.delete(id)
      this.circuitBreaker.reset(id)
    }
    await this.loadUserTasks()
    // 重建经 addTask 触发的节流写盘内容与磁盘一致,直接取消防无谓 IO
    if (this.userTasksWriteTimer) {
      clearTimeout(this.userTasksWriteTimer)
      this.userTasksWriteTimer = null
    }
  }

  /**
   * 出厂重置:清空内存里的用户任务 + agent-schedule 覆盖,并取消所有挂起写盘。
   *
   * batch165: 原实现只删了磁盘上的 cron.user.json,内存任务与 overrides 还在 ——
   * 之后任何 toggle/退出 flush 都会把旧任务写回去(教师看到"重置成功",重启后
   * 定时任务复活);`cron.schedule-overrides.json` 更是完全没删,自动任务的
   * 启用/删除状态在重置后原样保留。
   *
   * 契约:只清内存与定时器,不写盘(调用方随后删除 cron.user.json /
   * cron.schedule-overrides.json,进程马上 relaunch)。返回清掉的任务数供日志。
   * 系统任务(bitable/auto-backup、agent-schedule-*)保留由各自 register/sync 重建。
   */
  resetScheduleStateForFactoryReset(): number {
    if (this.userTasksWriteTimer) {
      clearTimeout(this.userTasksWriteTimer)
      this.userTasksWriteTimer = null
    }
    if (this.scheduleOverridesWriteTimer) {
      clearTimeout(this.scheduleOverridesWriteTimer)
      this.scheduleOverridesWriteTimer = null
    }
    let removed = 0
    for (const [id] of this.tasks) {
      if (!isUserTask(id)) continue
      this.unschedule(id)
      this.tasks.delete(id)
      this.nextRunAt.delete(id)
      this.circuitBreaker.reset(id)
      removed += 1
    }
    this.scheduleOverrides.clear()
    this.scheduleDeleted.clear()
    return removed
  }

  /** R87 BUG-1 修复：将用户任务持久化到 cron.user.json（节流避免高频写盘；shutdown 时立即 flush） */
  private persistUserTasksDebounced(): void {
    if (this.userTasksWriteTimer) return
    this.userTasksWriteTimer = setTimeout(() => {
      this.userTasksWriteTimer = null
      // batch160: 备份恢复正在替换 cron.user.json 时丢弃这次挂起写盘 ——
      // 否则会把恢复进来的任务覆盖回旧内存(batch96 同型窗口)。重建完成后
      // reloadUserTasksFromDisk 会以磁盘为准重建内存,丢这次写盘无副作用。
      if (cronWritesSuspended()) return
      void this.persistUserTasksNow()
    }, 500)
  }

  /** 立即落盘（graceful shutdown 调用） */
  async persistUserTasksNow(): Promise<void> {
    const userTasks: CronTask[] = []
    for (const [id, task] of this.tasks) {
      if (isUserTask(id)) userTasks.push(task)
    }
    await Promise.all([
      persistUserTasksFile(this.userTasksFilePath, userTasks),
      persistScheduleOverridesFile(
        this.scheduleOverridesFilePath,
        this.scheduleOverrides,
        this.scheduleDeleted,
      ),
    ])
  }

  private persistScheduleOverridesDebounced(): void {
    if (this.scheduleOverridesWriteTimer) return
    this.scheduleOverridesWriteTimer = setTimeout(() => {
      this.scheduleOverridesWriteTimer = null
      // batch160: 恢复替换期间同样丢弃挂起写盘(恢复后由 reloadUserTasksFromDisk
      // 从盘重建 overrides;batch142 已覆盖"只有 overrides 的包"也要重载)。
      if (cronWritesSuspended()) return
      void persistScheduleOverridesFile(
        this.scheduleOverridesFilePath,
        this.scheduleOverrides,
        this.scheduleDeleted,
      )
    }, 500)
  }

  setMainWindow(win: BrowserWindow) {
    this.mainWindow = win
  }

  /** 注入 agent 执行函数（由 agent-service 在初始化时调用） */
  setAgentRunner(
    fn: (
      agentId: string,
      prompt: string,
      win: BrowserWindow,
    ) => Promise<AgentExecution | undefined>,
  ) {
    this.agentRunner = fn
  }

  /** 列出所有任务 */
  listTasks(): CronTask[] {
    return Array.from(this.tasks.values())
  }

  /** 获取任务下次执行时间（P1-8） */
  getNextRunAt(taskId: string): string | undefined {
    return this.nextRunAt.get(taskId)
  }

  /** 添加任务 */
  addTask(task: Omit<CronTask, 'id'>): string {
    // 仅统计用户任务(排除 agent-schedule-* 和 feishu-bitable-sync 等系统任务)
    let userTaskCount = 0
    for (const id of this.tasks.keys()) {
      if (isUserTask(id)) userTaskCount++
    }
    if (userTaskCount >= CronService.MAX_USER_TASKS) {
      throw new Error(`Task limit reached (max ${CronService.MAX_USER_TASKS} user tasks)`)
    }
    const id = `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    // batch140: 缺省 enabled 默认 true — handler 注释承诺"服务层默认 enabled=true"
    // 且校验放行缺省,但原 {...task,id} 无默认,scheduleCronJob if(!task.enabled)
    // return → enabled:undefined 任务创建成功却静默停摆(batch76 同后果)。
    const fullTask: CronTask = { ...task, enabled: task.enabled ?? true, id }
    this.tasks.set(id, fullTask)
    this.schedule(id, fullTask)
    // R87 BUG-1 修复：用户任务落盘
    this.persistUserTasksDebounced()
    return id
  }

  /** 更新任务 */
  updateTask(id: string, patch: Partial<CronTask>) {
    const task = this.tasks.get(id)
    if (!task) return { success: false, error: 'Task not found' }

    this.unschedule(id)
    Object.assign(task, patch)
    this.schedule(id, task)

    // R87 BUG-1 修复：用户任务更新后落盘
    if (isUserTask(id)) this.persistUserTasksDebounced()
    return { success: true }
  }

  /** 删除任务 */
  removeTask(id: string) {
    // R169 修复: removeTask 对不存在的任务返回 success:true,与 toggleTask 行为不一致
    // 此前 removeTask('non-existent') 返回 {success:true},导致前端误以为删除成功
    if (!this.tasks.has(id)) {
      return { success: false, error: 'Task not found' }
    }
    this.unschedule(id)
    this.tasks.delete(id)
    this.nextRunAt.delete(id)
    this.circuitBreaker.reset(id)
    // R87 BUG-1 修复：用户任务删除后落盘
    if (isUserTask(id)) this.persistUserTasksDebounced()
    // 自动任务删除必须记入 deleted 覆盖,否则下次 syncAgentSchedules 会按 yaml 重建
    if (id.startsWith('agent-schedule-')) {
      this.scheduleDeleted.add(id)
      this.scheduleOverrides.delete(id)
      this.persistScheduleOverridesDebounced()
    }
    return { success: true }
  }

  /** 启用/禁用任务 */
  toggleTask(id: string, enabled: boolean) {
    const task = this.tasks.get(id)
    if (!task) return { success: false, error: 'Task not found' }

    task.enabled = enabled

    if (enabled) {
      this.schedule(id, task)
      // circuit-breaker: 重新启用任务时重置熔断,给用户"关掉再开"的恢复手段
      this.circuitBreaker.reset(id)
    } else {
      this.unschedule(id)
    }

    // R87 BUG-1 修复：用户任务状态变更后落盘
    if (isUserTask(id)) this.persistUserTasksDebounced()
    if (id.startsWith('agent-schedule-')) {
      this.scheduleOverrides.set(id, enabled)
      this.persistScheduleOverridesDebounced()
    }
    return { success: true }
  }

  /** 立即执行任务（手动触发，绕过熔断；成功则重置熔断状态） */
  async runNow(id: string): Promise<'executed' | 'skipped'> {
    return this.executeTask(id, 'manual')
  }

  /** 模拟 cron 定时触发执行（供测试与外部调度器使用）。与 cron 回调走同一路径，受熔断器约束。 */
  async triggerScheduled(id: string) {
    await this.executeTask(id, 'cron')
  }

  /** 获取执行日志 */
  getLogs(taskId?: string): CronLogEntry[] {
    if (taskId) {
      return this.logs.filter((l) => l.taskId === taskId)
    }
    return [...this.logs]
  }

  /** T4: 注册 bitable 同步任务(幂等 upsert 逻辑见 ./cron/bitable-sync.ts) */
  registerBitableSync(): void {
    registerBitableSyncTask({
      tasks: this.tasks,
      schedule: (id, task) => this.schedule(id, task),
      unschedule: (id) => this.unschedule(id),
      resetCircuitBreaker: (id) => this.circuitBreaker.reset(id),
    })
  }

  /** M33: 注册定时自动备份任务(幂等 upsert 逻辑见 ./cron/auto-backup-task.ts) */
  registerAutoBackup(): void {
    registerAutoBackupTask({
      tasks: this.tasks,
      schedule: (id, task) => this.schedule(id, task),
      unschedule: (id) => this.unschedule(id),
      resetCircuitBreaker: (id) => this.circuitBreaker.reset(id),
    })
  }

  /** T4: 执行一次 bitable 同步(graceful 降级,30s 超时;见 ./cron/bitable-sync.ts) */
  async executeBitableSync(): Promise<{
    success: boolean
    skipped?: string
    recordId?: string
    error?: string
  }> {
    return executeBitableSyncOnce()
  }

  /** 启动时从磁盘恢复历史日志 */
  async loadPersistedLogs(): Promise<void> {
    const entries = await readCronLogFile(this.logFilePath)
    if (entries) this.logs = entries
  }

  /** 为 Agent 的 schedule 字段自动创建 cron 任务(转换逻辑见 ./cron/task-persistence.ts)
   *  返回 agentId → cron taskIds 映射,供 AgentService 聚合 nextRunAt(P1-1) */
  syncAgentSchedules(
    agents: Array<{
      id: string
      name: string
      schedule: string[]
      schedulePrompts?: Array<string | undefined>
      modelTier: 'high_quality' | 'low_cost'
    }>,
  ): Map<string, string[]> {
    return syncAgentScheduleTasks(agents, {
      tasks: this.tasks,
      schedule: (id, task) => this.schedule(id, task),
      unschedule: (id) => this.unschedule(id),
      enabledOverrides: this.scheduleOverrides,
      deletedOverrides: this.scheduleDeleted,
    })
  }

  // ===========================================================
  // 内部方法
  // ===========================================================

  /** 调度绑定(时区读取 + nextRunAt 刷新 + M35 错过调度补偿见 ./cron/scheduler-binding.ts) */
  private schedule(id: string, task: CronTask) {
    scheduleCronJob(this.bindingState(), id, task, () => this.executeTask(id, 'cron'))
  }

  private unschedule(id: string) {
    unscheduleCronJob(this.bindingState(), id)
  }

  /** 调度绑定状态视图(M35: runningTasks/pushLog 供错过调度补偿判定与 skipped_missed 日志记录) */
  private bindingState(): SchedulerBindingState {
    return {
      scheduledJobs: this.scheduledJobs,
      nextRunAt: this.nextRunAt,
      runningTasks: this.runningTasks,
      pushLog: (entry) => this.pushLog(entry),
    }
  }

  /** 执行任务 — 执行流程本体见 ./cron/task-executor.ts(纯重构搬移,this 依赖经 ctx 注入)
   *  Critical 2.2: __feishu__ 路由到 executeBitableSync;High 2.3: per-task 锁;
   *  circuit-breaker: source='cron' 受熔断约束,source='manual' 绕过 */
  private async executeTask(
    taskId: string,
    source: 'cron' | 'manual' = 'cron',
  ): Promise<'executed' | 'skipped'> {
    return executeCronTask(
      {
        tasks: this.tasks,
        mainWindow: this.mainWindow,
        circuitBreaker: this.circuitBreaker,
        runningTasks: this.runningTasks,
        agentRunner: this.agentRunner,
        pushLog: (entry) => this.pushLog(entry),
        broadcastStatus: (id, task) => this.broadcastStatus(id, task),
      },
      taskId,
      source,
    )
  }

  /** 广播任务状态到渲染进程 */
  private broadcastStatus(taskId: string, task: CronTask) {
    sendToRenderer(this.mainWindow, IPC.IPC_CRON_STATUS_UPDATE, {
      taskId,
      lastRunAt: task.lastRunAt,
      lastStatus: task.lastStatus,
    })
  }

  /** 追加日志(内存上限 + 节流写盘见 ./cron/execution.ts) */
  private pushLog(entry: CronLogEntry) {
    pushLogEntry(this.logBufferState, entry)
  }

  /** 立即 flush 日志（graceful shutdown;失败回灌见 ./cron/execution.ts） */
  async flushLogs(): Promise<void> {
    await flushLogBuffer(this.logBufferState)
  }

  /** 优雅关闭 */
  async shutdown(): Promise<void> {
    if (this.logWriteTimer) {
      clearTimeout(this.logWriteTimer)
      this.logWriteTimer = null
    }
    if (this.userTasksWriteTimer) {
      clearTimeout(this.userTasksWriteTimer)
      this.userTasksWriteTimer = null
    }
    if (this.scheduleOverridesWriteTimer) {
      clearTimeout(this.scheduleOverridesWriteTimer)
      this.scheduleOverridesWriteTimer = null
    }
    await Promise.all([this.flushLogs(), this.persistUserTasksNow()])
    for (const [, job] of this.scheduledJobs) {
      void job.destroy()
    }
  }
}

export const cronService = new CronService()
