// =============================================================
// utils/delay — 全仓唯一延时实现(收口 atomic-write / execution-policy /
// weixin / dingtalk 四处逐字重复)。行为锚: 真实等待指定毫秒后 resolve。
// =============================================================

import { describe, expect, it } from 'vitest'
import { delay } from '../../../src/main/utils/delay'

describe('delay', () => {
  it('等待指定毫秒后 resolve(真实计时)', async () => {
    const start = Date.now()
    await delay(40)
    expect(Date.now() - start).toBeGreaterThanOrEqual(30)
  })

  it('resolve 值为 undefined', async () => {
    await expect(delay(1)).resolves.toBeUndefined()
  })

  it('0 毫秒也正常 resolve(不挂起)', async () => {
    await expect(delay(0)).resolves.toBeUndefined()
  })
})
