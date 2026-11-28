// =============================================================
// 慢调度器审计的哨兵(tests/renderer/slow-scheduler-sentinel.test.tsx)
//
// scripts/test-slow-scheduler.mjs 靠这个用例确认「推迟 setImmediate 的桩」真的进了当前 worker 的沙箱。
// 进不来的话整场审计会静默变成一次普通跑,所以那边把它没过直接判失败。平时(npm test)跳过。
//
// 判定留了余量:要求「至少推迟了配置值的一半」,而不是「不少于配置值」—— setTimeout(f, 15) 实际可能在
// performance.now() 的 14.2 ms 就触发(Linux 上如此,计时器有时钟粒度的提前量),按配置值卡会在
// 桩明明生效时误判失败。没生效时一次 setImmediate 只有零点几毫秒,一半(7.5 ms)足以分开。
// =============================================================

import { expect, it } from 'vitest'

const delay = Number(process.env.EA_SLOW_SCHEDULER_DELAY_MS ?? 0)

async function timeOneImmediate(): Promise<number> {
  const started = performance.now()
  await new Promise<void>((resolve) => setImmediate(resolve))
  return performance.now() - started
}

it.skipIf(!process.env.EA_SLOW_SCHEDULER)('慢调度器的桩在当前 worker 里生效: setImmediate 被推迟了', async () => {
  const samples = []
  for (let round = 0; round < 3; round += 1) samples.push(await timeOneImmediate())
  // 取最小值:三次都该被推迟,最小的一次最能说明「每一次都推迟了」
  expect(Math.min(...samples)).toBeGreaterThanOrEqual(delay / 2)
})
