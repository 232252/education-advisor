// =============================================================
// withTimeout — 超时参数防呆
// ms 为 NaN/负数/非有限数时 setTimeout 当 0 → 立即超时误杀正常等待。
// 非法 ms 必须同步抛错,不得静默立即超时。
// =============================================================

import { describe, expect, it } from 'vitest'
import { withTimeout } from '../../src/main/services/agent/timeout'

describe('withTimeout — 参数防呆', () => {
  it('ms 为 NaN 抛错(不得立即超时)', async () => {
    await expect(withTimeout(Promise.resolve('ok'), Number.NaN, 'task')).rejects.toThrow(
      'timeout ms must be a positive finite number',
    )
  })

  it('ms 为负数抛错', async () => {
    await expect(withTimeout(Promise.resolve('ok'), -1, 'task')).rejects.toThrow(
      'timeout ms must be a positive finite number',
    )
  })

  it('ms 为 Infinity 抛错(不得永不过期)', async () => {
    await expect(
      withTimeout(Promise.resolve('ok'), Number.POSITIVE_INFINITY, 'task'),
    ).rejects.toThrow('timeout ms must be a positive finite number')
  })

  it('正常 ms 内完成 → 返回值(回归锚)', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 1000, 'task')).resolves.toBe('ok')
  })

  it('超过 ms → 超时抛错(回归锚)', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 200))
    await expect(withTimeout(slow, 20, 'task')).rejects.toThrow('task timed out after 20ms')
  })
})
