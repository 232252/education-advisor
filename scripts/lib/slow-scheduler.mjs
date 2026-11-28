// =============================================================
// batch 218 — 慢调度器审计:把「等 A 就同步读 B」这类时序竞态从偶发变成必现(scripts/lib/slow-scheduler.mjs)
//
// 缺陷形态:渲染层测试里 `await waitFor(A)` 之后同步断言 B,B 若是 effect 或更晚的异步才写的,
// 就落在「A 那次提交之后、B 写入之前」的窗口里。机器空闲时窗口只有几十微秒,本机加压跑几十次
// 也撞不出来,CI 上偶尔红一次(batch217:macOS 上一次)。靠加次数复现不了,要把窗口拉大:
// 在任何人加载 React 之前,把调度器用的 setImmediate 换成「推迟 N 毫秒」的版本。
//
// 契约:
//   - slowEnv(env, stubPath, { delay }):vitest 子进程的环境 —— NODE_OPTIONS 追加 --require <桩>,
//     保留原有的 NODE_OPTIONS,并带上开关与延迟;
//   - sentinelStatus(report):从 vitest 的 JSON 报告里读哨兵用例的结论(passed / 其它 / 没找到);
//   - verdict(exitCode, status, checked):整场审计算不算数 —— 桩没进到 worker 里就不算,
//     否则整场会静默变成一次普通跑。
// =============================================================

/** 每个调度器任务推迟多少毫秒。15 ms 足以让 waitFor 的定时检查插进「提交」与「之后的 effect」之间 */
export const DEFAULT_DELAY_MS = 15
/** 哨兵用例所在文件(与 tests/renderer 一起被跑到;名字用来在报告里认它) */
export const SENTINEL_FILE = 'slow-scheduler-sentinel.test.tsx'
export const SENTINEL_TITLE = '慢调度器的桩'

/**
 * 延迟必须大于 0:0 等于关掉桩,而哨兵「至少推迟 0 ms」照样通过 —— 审计会静默变成空跑。
 * @param {string | number | undefined} value 环境变量 EA_SLOW_SCHEDULER_DELAY_MS 的原值
 */
export function resolveDelay(value) {
  const delay = Number(value === '' || value === undefined ? DEFAULT_DELAY_MS : value)
  if (!Number.isFinite(delay) || delay <= 0) {
    throw new Error(`EA_SLOW_SCHEDULER_DELAY_MS 必须是大于 0 的毫秒数,收到:${String(value)}`)
  }
  return delay
}

/**
 * @param {Record<string, string>} env 父进程环境
 * @param {string} stubPath 预加载桩的绝对路径
 * @param {{ delay?: number }} [options]
 */
export function slowEnv(env, stubPath, { delay = DEFAULT_DELAY_MS } = {}) {
  const existing = String(env.NODE_OPTIONS ?? '').trim()
  // NODE_OPTIONS 的双引号里反斜杠是转义符:Windows 路径必须换成正斜杠,否则 --require 找不到文件
  const require = `--require "${String(stubPath).split('\\').join('/')}"`
  return {
    ...env,
    NODE_OPTIONS: existing ? `${existing} ${require}` : require,
    EA_SLOW_SCHEDULER: '1',
    EA_SLOW_SCHEDULER_DELAY_MS: String(delay),
  }
}

/** vitest JSON 报告里哨兵用例的结论 */
export function sentinelStatus(report) {
  for (const file of report?.testResults ?? []) {
    for (const test of file.assertionResults ?? []) {
      if (!String(file.name ?? '').includes(SENTINEL_FILE) && !String(test.fullName ?? '').includes(SENTINEL_TITLE)) continue
      return test.status === 'passed' ? 'passed' : `not passed (${test.status ?? 'unknown'})`
    }
  }
  return 'missing'
}

/**
 * @param {number} exitCode vitest 的退出码
 * @param {string} status sentinelStatus 的结果
 * @param {boolean} checked 这次有没有查哨兵(用 -t 筛用例时没法查)
 */
export function verdict(exitCode, status, checked) {
  if (checked && status !== 'passed') {
    return {
      ok: false,
      text:
        `慢调度器的桩没有生效(哨兵:${status})—— 这场审计等于一次普通跑,不算数。` +
        'NODE_OPTIONS 里的 --require 要在 tests/setup.ts 加载 React 之前进到 worker 的沙箱,见 scripts/lib/slow-scheduler.mjs。',
    }
  }
  return { ok: exitCode === 0, text: exitCode === 0 ? '慢调度器下全绿' : `慢调度器下有失败(退出码 ${exitCode}):按「等条件」改写,见 docs/QUALITY_PLAYBOOK.md 1.9` }
}
