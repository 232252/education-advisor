'use strict';
// 慢调度器审计的预加载桩(scripts/test-slow-scheduler.mjs 用 --require 挂上):
// 在任何人加载 React 之前,把调度器用的 setImmediate 换成「推迟 N 毫秒」的版本,
// 把「提交」与「之后的 effect」之间的窗口拉大到每次都撞得上。
// 只在那场审计里用;平时的 npm test 不经过它。
const delay = Number(process.env.EA_SLOW_SCHEDULER_DELAY_MS ?? 0)
if (Number.isFinite(delay) && delay > 0) {
  globalThis.setImmediate = function delayedSetImmediate(fn, ...args) {
    return setTimeout(() => fn(...args), delay)
  }
  globalThis.clearImmediate = clearTimeout
}
