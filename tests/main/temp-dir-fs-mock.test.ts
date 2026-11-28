// =============================================================
// batch 220 — 测试文件自己 mock 掉 node:fs/promises 时,临时目录助手的清理不能跟着失效
//
// 缺陷形态:助手用 import 进来的 fsp.rm 删目录;测试文件里一句 vi.mock('node:fs/promises') 会把
// 这个 import 也换成替身 —— 清理静默失效,目录每轮都留下(template-calibrate 实测:单跑必留,
// 此前靠整轮的登记簿兜底才没进残留数)。助手的文件操作改走原生 require,不经过 vitest 的 mock。
// =============================================================

import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { tempDir } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({ rm: vi.fn(async () => undefined) }))
// 与 template-calibrate 同一种写法:换掉默认导出上的 rm(助手用的正是默认导出)
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, default: { ...actual.default, rm: mocks.rm } }
})

const made: string[] = []

describe('助手在 fs 被 mock 的文件里', () => {
  it('建出的目录真实存在;用例结束后照样被删,而且没走被 mock 的 rm', () => {
    const dir = tempDir('ea-fs-mock-')
    made.push(dir)
    expect(existsSync(dir)).toBe(true)
  })

  it('上一个用例建的目录已经没了', () => {
    expect(existsSync(made[0])).toBe(false)
    expect(mocks.rm).not.toHaveBeenCalled()
  })
})
