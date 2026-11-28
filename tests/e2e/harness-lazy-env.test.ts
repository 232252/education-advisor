// =============================================================
// batch 219b — e2e 环境懒建:整组被跳过时一个目录都不建
//
// 缺陷形态:createEaaEnv 在被调用时就 mkdtemp,而测试文件在模块顶层调用它;没有 eaa 二进制的平台
// (macOS 的 CI)整组 describe.skip —— vitest 在「一个用例都没跑」的文件里不执行任何钩子,
// afterAll 里的清理永远走不到:每轮全量在 macOS 留 3 个 eaa-e2e-/eaa-render-/eaa-pages- 目录
// (Windows / Linux 有二进制、用例真跑,所以看不见;是 LEAK_BUDGET 压到 0 之后的分支 CI 照出来的)。
// 契约:第一次用到 testRoot / testData 才建目录(带种子);cleanup 删掉;没用到过就不建。
// =============================================================

import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { createEaaEnv } from './harness'

const PREFIX = 'ea-harness-lazy-'
// 只读:数系统临时目录下本前缀的目录(断言助手的行为,不往 tmpdir() 根下写东西)
const rootsWithPrefix = () => readdirSync(tmpdir()).filter((name) => name.startsWith(PREFIX))

it('createEaaEnv 在用到之前不建目录;第一次用到才建(带种子);reset 全删重建;cleanup 删掉', () => {
  const before = rootsWithPrefix().length
  const env = createEaaEnv(PREFIX)
  expect(rootsWithPrefix().length).toBe(before)

  const data = env.testData
  expect(rootsWithPrefix().length).toBe(before + 1)
  expect(dirname(data)).toBe(env.testRoot)
  expect(existsSync(join(data, 'entities', 'entities.json'))).toBe(true)
  // 再次读取是同一个目录
  expect(env.testData).toBe(data)

  env.resetEaaData()
  expect(existsSync(join(data, 'events', 'events.json'))).toBe(true)

  env.cleanup()
  expect(rootsWithPrefix().length).toBe(before)
  expect(existsSync(env.testRoot)).toBe(false)
})
