// =============================================================
// 慢调度器审计的哨兵(tests/renderer/slow-scheduler-sentinel.test.tsx)
//
// scripts/test-slow-scheduler.mjs 靠这个用例确认「推迟 setImmediate 的桩」真的进了当前 worker 的沙箱。
// 进不来的话整场审计会静默变成一次普通跑,所以那边把它没过直接判失败。平时(npm test)跳过。
// =============================================================

import { expect, it } from 'vitest'

const delay = Number(process.env.EA_SLOW_SCHEDULER_DELAY_MS ?? 0)

it.skipIf(!process.env.EA_SLOW_SCHEDULER)('慢调度器的桩在当前 worker 里生效: setImmediate 被推迟了', async () => {
  const started = performance.now()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(performance.now() - started).toBeGreaterThanOrEqual(delay)
})
