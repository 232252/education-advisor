#!/usr/bin/env node
// =============================================================
// scripts/test-private-tmp.mjs
// 用私有的临时目录跑 vitest:测试往 os.tmpdir() 下写的东西不再落到真正的系统临时目录里;
// 跑完整个删掉,并数一数还剩多少(= 测试没清理的),超过预算就失败。
// 只改该平台 os.tmpdir() 读的那个变量(Windows:TEMP / TMP;其余:TMPDIR),别的环境变量不动。
//
//   npm test                              # = node scripts/test-private-tmp.mjs run
//   npm run test:coverage                 # = … run --coverage
//   npm test -- tests/main/foo.test.ts    # 参数原样透给 vitest
//   npm run test:watch                    # = … (不带 run)
//
// 环境变量:
//   EA_TEST_TMP_ROOT=<dir>      指定私有目录,跑完不删(逐文件的泄漏报告用)
//   EA_TEST_LEAK_BUDGET=<n>     临时改预算(只用于排查;要改常量请改 scripts/lib/test-private-tmp.mjs)
//
// 规则与取舍见 scripts/lib/test-private-tmp.mjs 的头注释。
// =============================================================

import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LEAK_BUDGET,
  childEnv,
  finishRoot,
  judge,
  privateTmpRoot,
  sweepStale,
} from './lib/test-private-tmp.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VITEST = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')
const args = process.argv.slice(2)

const ownsRoot = !process.env.EA_TEST_TMP_ROOT
const root = privateTmpRoot(process.env, tmpdir(), process.pid)
const budget = Number(process.env.EA_TEST_LEAK_BUDGET ?? LEAK_BUDGET)
mkdirSync(root, { recursive: true })

if (ownsRoot) {
  const swept = sweepStale(tmpdir(), Date.now())
  if (swept > 0) console.log(`[test-private-tmp] 清掉 ${swept} 个早先崩溃留下的私有临时目录`)
}

let finished = false
const finish = (code, signal) => {
  if (finished) return
  finished = true
  const { swept, left } = finishRoot(root)
  if (swept.length > 0) {
    // 不算残留(目录是助手建的、本来就该删),但要让人看见。两种成因,按「← 创建它的测试文件」去查:
    //   ① 收尾之后又被写回来 —— 那个测试的收尾没把挂着的异步工作落定(单跑这个文件也会出现这一行);
    //   ② 整个一轮都没人删 —— 文件里一个用例都没跑起来(整组被跳过、-t 过滤),钩子不执行,却在收集阶段
    //      (模块顶层 / describe 顶层)建了目录:把建目录挪进 beforeAll。
    // -t 过滤时后一种会成批出现(模块顶层建目录的文件都没跑),属预期。
    console.log(`\n[test-private-tmp] 整轮结束时补删 ${swept.length} 个目录(收尾之后又被写回来,或整组没跑、钩子没执行):${swept.slice(0, 10).join(', ')}`)
  }
  const result = judge(left.length, budget)
  console.log(`\n[test-private-tmp] ${result.text}`)
  if (left.length > 0) {
    const shown = left.slice(0, 30).join(', ')
    console.log(`  ${shown}${left.length > 30 ? ` …(+${left.length - 30})` : ''}`)
  }
  if (ownsRoot) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[test-private-tmp] 私有目录没删掉(${error.code ?? error.message}),下次跑测试时会清:${root}`)
    }
  }
  const testsPassed = code === 0
  process.exit(testsPassed && !result.ok ? 1 : (code ?? 1))
}

const child = spawn(process.execPath, [VITEST, ...args], {
  cwd: ROOT,
  stdio: 'inherit',
  env: childEnv(process.env, root),
})
child.on('error', (error) => {
  console.error(`[test-private-tmp] vitest 没能启动:${error.message}`)
  finish(1)
})
child.on('exit', (code, signal) => finish(code, signal))
// 兜底:上面的 finish 没走到(比如 vitest 把本进程带崩之前)也把目录删掉
process.on('exit', () => {
  if (ownsRoot) rmSync(root, { recursive: true, force: true })
})
