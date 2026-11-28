#!/usr/bin/env node
// 测试临时目录泄漏报告:把每个测试文件单独跑在一个私有的临时目录里,报告谁往里写了东西没清理。
//
//   npm run test:leaks                   # 门禁名单里的文件(还在直接建目录的那些),串行约 3 分钟
//   npm run test:leaks -- weixin         # 只跑路径里含这个词的文件
//   npm run test:leaks -- --all          # 全部测试文件,默认 4 路并行,约 10 分钟
//   npm run test:leaks -- --all --jobs 6
//
// 纯巡检,退出码恒为 0:哪个文件先迁,看这份报告;迁完把 scripts/lib/test-private-tmp.mjs 的
// LEAK_BUDGET 压低(每跑一轮 npm test 都会数一遍)。
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allowlistedTestFiles, formatLeakReport, measureLeaks } from './lib/temp-leak-report.mjs'
import { listTestFiles } from './lib/test-temp-hygiene.mjs'
import { childEnv, finishRoot } from './lib/test-private-tmp.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const GATE = join(ROOT, 'tests', 'main', 'test-temp-dir-hygiene.test.ts')
const VITEST = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const all = args.includes('--all')
const jobs = Math.max(1, Number(flag('--jobs', all ? 4 : 1)))
const filter = args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--jobs')

const files = all
  ? listTestFiles(ROOT)
  : allowlistedTestFiles(readFileSync(GATE, 'utf8'))
let counter = 0
const started = Date.now()

const result = await measureLeaks({
  files,
  filter,
  jobs,
  onResult: (row) => {
    const elapsed = ((Date.now() - started) / 1000).toFixed(0)
    console.log(`${String(row.added.length).padStart(5)}  ${row.status.padEnd(12)}${row.file}   [${elapsed}s]`)
  },
  run: (file) => {
    // 每个文件各有自己的私有临时目录,并行时互不干扰;跑完看剩下什么,然后整个删掉
    const root = join(tmpdir(), `ea-leak-${process.pid}-${counter++}`)
    mkdirSync(root, { recursive: true })
    try {
      const out = spawnSync(process.execPath, [VITEST, 'run', file, '--reporter=dot'], {
        cwd: ROOT,
        stdio: 'ignore',
        timeout: 180_000,
        env: childEnv(process.env, root),
      })
      if (out.error) throw out.error
      if (out.status !== 0) {
        const error = new Error(`vitest ${out.status ?? out.signal}`)
        error.status = out.status
        error.signal = out.signal
        throw error
      }
      // 与整轮同一个口径:先按登记簿把助手建过、收尾之后又被写回来的目录补删,再数剩下的
      return { added: finishRoot(root).left }
    } finally {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        console.warn(`私有目录没删掉,下次跑 npm test 时会清:${root}`)
      }
    }
  },
})
console.log(formatLeakReport(result))
