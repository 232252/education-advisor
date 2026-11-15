// =============================================================
// batch 39 — AgentRunQueue abort 后旧代出队不得偷减新代深度
// 深度语义: enqueue +1,出队(开始执行)即 -1 → 深度=尚未出队的等待数。
// abortQueued 删除 depths,但旧代死任务出队时仍执行
// depths.set(id, max(0, get-1)),减掉的是 abort 后新 enqueue 的计数。
// 触发: 队首占住→排 7 旧代→abort→排 8 新代(挂起)→放行队首→7 个旧代
// 死任务逐个出队把新代深度偷减→maxDepth=8 闸门失效,可无限入队。
// 契约: 旧代(非当前代)任务出队不自减深度,新代计数不被偷减。
// =============================================================

import { describe, expect, it } from 'vitest'
import { AgentRunQueue } from '../../src/main/services/agent/run-queue'

function deferred<T = void>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

describe('AgentRunQueue — abort 后深度计数', () => {
  it('旧代死任务出队不偷减新代深度(闸门不失效)', async () => {
    const q = new AgentRunQueue()
    const id = 'ag1'

    // 队首占住一个在途运行(deferred 不 resolve),出队后深度归 0
    const head = deferred()
    q.enqueue(id, () => head.promise)
    await flush()
    expect(q.getDepth(id)).toBe(0) // 队首已出队执行中

    // 排 7 个旧代等待任务(深度 7)
    for (let i = 0; i < 7; i++) q.enqueue(id, async () => undefined)
    await flush()
    expect(q.getDepth(id)).toBe(7)

    // abort: 代数 +1,深度清零(7 个旧代等待任务成死任务)
    q.abortQueued(id)
    expect(q.getDepth(id)).toBe(0)

    // abort 后新入队 8 个新代任务,全部挂起(不出队完成,深度稳定)
    const newGens = Array.from({ length: 8 }, () => deferred())
    for (const d of newGens) q.enqueue(id, () => d.promise)
    await flush()
    expect(q.getDepth(id)).toBe(8)

    // 放行队首 → 7 个旧代死任务逐个出队(代数已变,放弃执行),
    // 随后新代任务开始出队执行(挂起,深度逐个 -1)
    head.resolve()
    await flush()

    // 旧代出队不得偷减新代深度: 7 个旧代死任务出队不自减,
    // 新代 8 个里队首 1 个已出队执行中(-1),其余 7 个等待 → 深度应为 7。
    // (缺陷下旧代偷减会把深度减到 0 甚至更低,闸门失效)
    expect(q.getDepth(id)).toBe(7)

    // 收尾: 放行所有新代任务
    for (const d of newGens) d.resolve()
    await flush()
    expect(q.getDepth(id)).toBe(0)
  })

  it('正常出队(同代)仍自减深度(回归锚)', async () => {
    const q = new AgentRunQueue()
    const id = 'ag2'
    const head = deferred()
    q.enqueue(id, () => head.promise)
    q.enqueue(id, async () => undefined)
    await flush()
    // 队首出队执行中(-1),第二个等待 → 深度 1
    expect(q.getDepth(id)).toBe(1)
    head.resolve()
    await flush()
    // 第二个同代任务出队执行完毕,深度归 0
    expect(q.getDepth(id)).toBe(0)
  })
})