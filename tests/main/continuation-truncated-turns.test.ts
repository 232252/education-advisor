// =============================================================
// batch 104 — 截断续跑被轮次闸短路(batch93 同型漏网)
// answerLooksUnfinished 的 turnCount>=MIN_TURN_COUNT 提前 return false
// 先于 TRUNCATED_STOP 判定: ≥3 轮工具后最终轮 length 截断短输出被
// 静默记完成(函数头注释明言"触顶截断仍要续跑")。
// 契约: 截断短输出无论轮次都要续跑;正常 stop 多轮短答仍是完成。
// =============================================================

import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { answerLooksUnfinished } = await import('../../src/main/services/agent/continuation')
const { MIN_OUTPUT_CHARS, MIN_TURN_COUNT } = await import(
  '../../src/main/services/agent-model-selector'
)

describe('answerLooksUnfinished — 截断优先于轮次闸', () => {
  it('多轮后 length 截断短输出仍续跑(缺陷形态: 轮次闸短路)', () => {
    expect(
      answerLooksUnfinished({
        outputLength: 10,
        turnCount: MIN_TURN_COUNT,
        stopReason: 'length',
      }),
    ).toBe(true)
    expect(
      answerLooksUnfinished({
        outputLength: 10,
        turnCount: MIN_TURN_COUNT + 2,
        stopReason: 'max_tokens',
      }),
    ).toBe(true)
  })

  it('多轮后正常 stop 短答仍是完成(回归锚)', () => {
    expect(
      answerLooksUnfinished({ outputLength: 10, turnCount: MIN_TURN_COUNT, stopReason: 'stop' }),
    ).toBe(false)
  })

  it('截断但输出已足够长不续跑(回归锚)', () => {
    expect(
      answerLooksUnfinished({
        outputLength: MIN_OUTPUT_CHARS + 100,
        turnCount: 1,
        stopReason: 'length',
      }),
    ).toBe(false)
  })

  it('空输出无论轮次续跑(batch93 回归锚)', () => {
    expect(
      answerLooksUnfinished({ outputLength: 0, turnCount: MIN_TURN_COUNT + 1, stopReason: 'stop' }),
    ).toBe(true)
  })

  it('aborted 不续跑(回归锚)', () => {
    expect(
      answerLooksUnfinished({ outputLength: 10, turnCount: 1, stopReason: 'aborted' }),
    ).toBe(false)
  })
})
