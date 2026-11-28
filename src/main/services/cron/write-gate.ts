// =============================================================
// cron/write-gate — 外部文件替换期间的"暂停定时写盘"闸门
//
// 场景(batch160):备份恢复会整体替换 `cron.user.json`。恢复流程是
// 「先写文件 → 再让 cronService 从盘重建」,而 cronService 的用户任务写盘是
// 500ms 节流:教师在恢复前刚点过开关的话,那次挂起的写盘可能在"文件已替换、
// 重建尚未发生"的窗口里落地,把恢复进来的任务覆盖回旧内存(batch96 事故的同型
// 窗口,只是触发条件更隐蔽 —— 恢复越快越难复现,慢机器/高负载下才偶发,
// 全量并行跑测时就表现为 cron-reload-after-restore 偶发红灯)。
//
// 契约:恢复流程进入文件替换前 suspendCronWrites(),替换+重建完成后
// resumeCronWrites();期间到点的节流写盘直接丢弃(重建会以磁盘为准重建内存)。
//
// 实现刻意做成独立小模块(不依赖 cron-service),让 backup-service 静态导入时
// 不会把整条定时任务链拖进每个备份调用方。
// =============================================================

let suspendDepth = 0

/** 进入"外部替换中"状态(可嵌套,按深度计数) */
export function suspendCronWrites(): void {
  suspendDepth += 1
}

/** 退出"外部替换中"状态;与 suspend 成对调用 */
export function resumeCronWrites(): void {
  suspendDepth = Math.max(0, suspendDepth - 1)
}

/** 当前是否处于外部替换中(节流写盘据此丢弃) */
export function cronWritesSuspended(): boolean {
  return suspendDepth > 0
}

/** 仅测试用:强制复位闸门,避免跨用例泄漏 */
export function resetCronWriteGateForTests(): void {
  suspendDepth = 0
}
