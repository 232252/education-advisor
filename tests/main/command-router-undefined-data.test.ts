// batch 134 — command router success 但 data=undefined 误报"执行失败"
// result.data !== null 放行 undefined → JSON.stringify(undefined) 返回
// undefined → truncate(undefined).length TypeError,被 dispatch catch 后
// 回"命令执行失败"。CLI JSON 缺 data 键即触发(batch133 == null 同族)。

import { describe, expect, it } from 'vitest'
import { createDefaultRouter } from '../../src/main/services/channels/runtime/command/router'

function ctxWithData(data: unknown) {
  return {
    runEAA: async () => ({ success: true, data }),
    listAgents: () => [],
    runAgent: async () => '',
  } as never
}

describe('命令路由 — success 无 data', () => {
  it('data=undefined 回无输出而非执行失败(缺陷形态: TypeError 误报)', async () => {
    const router = createDefaultRouter()
    const text = (await router.dispatch('/dashboard', ctxWithData(undefined)))!
    expect(text).not.toContain('执行失败')
    expect(text).toContain('无输出')
  })

  it('data=null 照常无输出(回归锚)', async () => {
    const router = createDefaultRouter()
    const text = (await router.dispatch('/dashboard', ctxWithData(null)))!
    expect(text).toContain('无输出')
  })

  it('data 对象照常序列化(回归锚)', async () => {
    const router = createDefaultRouter()
    const text = (await router.dispatch('/dashboard', ctxWithData({ count: 3 })))!
    expect(text).toContain('count')
  })

  it('data 字符串照常(回归锚)', async () => {
    const router = createDefaultRouter()
    const text = (await router.dispatch('/dashboard', ctxWithData('正常输出')))!
    expect(text).toBe('正常输出')
  })
})