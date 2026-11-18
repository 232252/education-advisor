// =============================================================
// batch 106 — refineRubric fullMark 布尔透传
// Number(q.fullMark): true→1 通过正数校验,rubric-refine
// Math.min(…,fullMark) 把扣分点全钳成 -1。契约: 布尔/数组等非
// number 非纯数字字符串拒绝;合法 number 与数字字符串照常。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ refine: vi.fn() }))

vi.mock('../../src/main/services/grading/rubric-refine', () => ({
  refineRubricStandards: mocks.refine,
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/grading-fullmark-bool' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerGradingHandlers } = await import('../../src/main/ipc/grading-handlers')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')

const event = {} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.refine.mockResolvedValue([])
  registerGradingHandlers()
})

describe('refineRubric — fullMark 类型守卫', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['数组', [10]],
    ['对象', { v: 10 }],
  ])('fullMark 为 %s 拒绝(缺陷形态: Number 强转透传)', async (_label, bad) => {
    const r = (await invokeRegisteredHandler('grading:refine-rubric', event, [
      [{ id: 'q1', title: '计算', fullMark: bad }],
    ])) as { success: boolean }
    expect(r.success).toBe(false)
    expect(mocks.refine).not.toHaveBeenCalled()
  })

  it('合法 number 照常(回归锚)', async () => {
    const r = (await invokeRegisteredHandler('grading:refine-rubric', event, [
      [{ id: 'q1', title: '计算', fullMark: 10 }],
    ])) as { success: boolean }
    expect(r.success).toBe(true)
    expect(mocks.refine).toHaveBeenCalled()
  })
})
