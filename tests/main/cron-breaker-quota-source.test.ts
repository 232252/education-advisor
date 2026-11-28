// =============================================================
// batch 90 — cron 熔断只按权威错误判定配额,不扫模型正文
// 缺陷 A(误熔断): recordAgentRunOutcome 把 execution.output 喂给
//   circuitBreaker.recordFailure。有部分输出时 output = 模型正文 + 错误尾注,
//   正文里出现「429 / quota / 配额 / 用量上限」子串即被判配额失败
//   (周报正文写"本月 API 配额使用率"、订单号 1429、4290 分都会命中),
//   连续 3 次 → tripped,该任务此后所有定时触发被跳过、静默停摆,
//   日志只留 skipped_circuit_breaker,教师须手动 runNow 或关开开关才恢复。
// 缺陷 B(漏熔断): errMsg 用 rawErr.slice(0, 500) 从「开头」截断,
//   而错误尾注在 output 「末尾」(R170 有意拼接以保证配额词可被匹配)。
//   周报类长正文超 500 字时配额关键词被整段砍掉 → R170 的修复被抵消,
//   真配额耗尽反而不熔断,cron 继续空转烧 token。
// 契约: 配额分类只看权威错误(execution.error);真实配额错误仍能熔断;
//   日志文本仍截断防爆(保留含错误信息的尾部)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import type { AgentExecution, CronLogEntry, CronTask } from '@shared/types'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// execution.ts → logger → log/state 在模块顶层读 app.getPath('userData')
const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return path.join(fileTmpDir(), 'cron-breaker-test')
    throw new Error(`Unexpected path: ${name}`)
  }),
}))
vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

const { CircuitBreakerRegistry, recordAgentRunOutcome } = await import(
  '../../src/main/services/cron/execution'
)

const taskId = 'task-1'

function makeTask(): CronTask {
  return {
    id: taskId,
    name: '周报任务',
    agentId: 'weekly-reporter',
    expression: '0 8 * * 1',
    prompt: '生成本周周报',
    enabled: true,
    modelTier: 'high_quality',
  }
}

function makeExecution(
  over: Partial<AgentExecution> & { status: AgentExecution['status'] },
): AgentExecution {
  return {
    id: 'exec-1',
    agentId: 'weekly-reporter',
    prompt: '生成本周周报',
    output: '',
    startedAt: 1_700_000_000_000,
    durationMs: 100,
    tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    cost: 0,
    ...over,
  }
}

/** 长正文: 模拟周报输出(> 500 字),用于验证尾部错误不被截掉 */
function longBody(seed: string): string {
  return `本周教学情况汇总:${seed}`.repeat(120)
}

interface Harness {
  registry: CircuitBreakerRegistry
  logs: CronLogEntry[]
  run: (execution: AgentExecution | undefined) => { task: CronTask }
}

function harness(): Harness {
  const registry = new CircuitBreakerRegistry()
  const logs: CronLogEntry[] = []
  return {
    registry,
    logs,
    run(execution) {
      const task = makeTask()
      recordAgentRunOutcome({
        task,
        taskId,
        timestamp: Date.now(),
        startTime: Date.now() - 100,
        execution,
        circuitBreaker: registry,
        pushLog: (e) => logs.push(e),
      })
      return { task }
    },
  }
}

describe('缺陷 A — 正文里的配额词不得触发熔断', () => {
  let h: Harness
  beforeEach(() => {
    h = harness()
  })

  it('正文含「配额」但错误是网络失败 → 不熔断(原实现连续 3 次即停摆)', () => {
    for (let i = 0; i < 5; i++) {
      h.run(
        makeExecution({
          status: 'error',
          // R170 形态: 有部分输出时 output = 正文 + 错误尾注
          output: '本月 API 配额使用率已达 60%,请留意。\n\n[中断] network timeout',
          error: 'network timeout',
        }),
      )
    }
    expect(h.registry.isTripped(taskId)).toBe(false)
  })

  it('正文含数字子串 429(订单号 1429 / 金额 4290)→ 不熔断', () => {
    for (let i = 0; i < 5; i++) {
      h.run(
        makeExecution({
          status: 'error',
          output: '订单号 1429 已处理,金额 4290 元。\n[error] upstream connect error',
          error: 'upstream connect error',
        }),
      )
    }
    expect(h.registry.isTripped(taskId)).toBe(false)
  })

  it('正文含「用量上限」但真实错误是鉴权失败 → 不熔断', () => {
    for (let i = 0; i < 5; i++) {
      h.run(
        makeExecution({
          status: 'error',
          output: '提示:免费额度用量上限为 1000 次。\n[error] invalid api key',
          error: 'invalid api key',
        }),
      )
    }
    expect(h.registry.isTripped(taskId)).toBe(false)
  })

  it('任务仍记为 error 并写日志(失败不被静默吞掉)', () => {
    const { task } = h.run(
      makeExecution({ status: 'error', output: '配额使用率正文', error: 'network timeout' }),
    )
    expect(task.lastStatus).toBe('error')
    expect(h.logs).toHaveLength(1)
    expect(h.logs[0]?.status).toBe('error')
  })
})

describe('缺陷 B — 真实配额错误即使正文超长仍须熔断(R170 不被截断抵消)', () => {
  let h: Harness
  beforeEach(() => {
    h = harness()
  })

  it('长正文 + 尾部真配额错误 → 连续 3 次熔断', () => {
    for (let i = 0; i < 3; i++) {
      h.run(
        makeExecution({
          status: 'error',
          output: `${longBody('段落')}HTTP 429 Too Many Requests`,
          error: 'HTTP 429 Too Many Requests',
        }),
      )
    }
    expect(h.registry.isTripped(taskId)).toBe(true)
  })

  it('长正文 + 中文配额错误 → 熔断', () => {
    for (let i = 0; i < 3; i++) {
      h.run(
        makeExecution({
          status: 'error',
          output: `${longBody('段落')}已达用量上限`,
          error: '已达用量上限',
        }),
      )
    }
    expect(h.registry.isTripped(taskId)).toBe(true)
  })

  it('短正文真配额错误 → 熔断(回归锚)', () => {
    for (let i = 0; i < 3; i++) {
      h.run(makeExecution({ status: 'error', output: '429 rate limit', error: '429 rate limit' }))
    }
    expect(h.registry.isTripped(taskId)).toBe(true)
  })

  it('成功执行重置熔断(回归锚)', () => {
    for (let i = 0; i < 3; i++) {
      h.run(makeExecution({ status: 'error', output: 'quota exceeded', error: 'quota exceeded' }))
    }
    expect(h.registry.isTripped(taskId)).toBe(true)
    h.run(makeExecution({ status: 'success', output: '周报已生成' }))
    expect(h.registry.isTripped(taskId)).toBe(false)
  })

  it('普通失败(非配额)永不熔断(回归锚)', () => {
    for (let i = 0; i < 10; i++) {
      h.run(makeExecution({ status: 'error', output: '网络抖动', error: '网络抖动' }))
    }
    expect(h.registry.isTripped(taskId)).toBe(false)
  })

  it('用户主动中止(aborted)不喂熔断器 — 连续取消含配额字样的正文也不停摆', () => {
    for (let i = 0; i < 5; i++) {
      // aborted 时 output 是纯模型正文(无错误尾注),扫它等于拿正文猜配额
      h.run(makeExecution({ status: 'aborted', output: '本月 API 配额使用率已达 60%' }))
    }
    expect(h.registry.isTripped(taskId)).toBe(false)
  })
})

describe('兼容与日志契约', () => {
  let h: Harness
  beforeEach(() => {
    h = harness()
  })

  it('无 error 字段的旧执行记录仍按 output 尾部判定(向后兼容)', () => {
    // 旧数据/其他构造点未填 error 时,退化为扫 output 尾部而非全文
    for (let i = 0; i < 3; i++) {
      h.run(makeExecution({ status: 'error', output: `${longBody('段落')}HTTP 429` }))
    }
    expect(h.registry.isTripped(taskId)).toBe(true)
  })

  it('无 error 字段且正文含配额词、尾部是普通错误 → 不熔断', () => {
    for (let i = 0; i < 5; i++) {
      h.run(
        makeExecution({
          status: 'error',
          output: `${longBody('配额使用率')}\n[error] network timeout`,
        }),
      )
    }
    expect(h.registry.isTripped(taskId)).toBe(false)
  })

  it('execution 为 undefined(排队期 abort)仍记 error 且不熔断', () => {
    const { task } = h.run(undefined)
    expect(task.lastStatus).toBe('error')
    expect(h.registry.isTripped(taskId)).toBe(false)
    expect(h.logs[0]?.error).toContain('中止')
  })

  it('日志 error 文本仍被截断(防爆内存/JSONL),长度有界', () => {
    h.run(makeExecution({ status: 'error', output: longBody('超长'), error: 'network timeout' }))
    const err = h.logs[0]?.error ?? ''
    expect(err.length).toBeLessThanOrEqual(510)
    // 截断须保留错误信息(尾部),不能只剩正文开头
    expect(err).toContain('network timeout')
  })

  it('timeout 状态同样参与判定(真实配额超时不被漏掉)', () => {
    for (let i = 0; i < 3; i++) {
      h.run(
        makeExecution({
          status: 'timeout',
          output: `${longBody('段落')}429 quota`,
          error: '429 quota',
        }),
      )
    }
    expect(h.registry.isTripped(taskId)).toBe(true)
  })
})
