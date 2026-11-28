#!/usr/bin/env node
// 测试临时目录泄漏报告:逐个运行门禁名单里尚未迁移的测试文件,报告谁在系统临时目录留了目录。
//
//   npm run test:leaks                 # 全部名单(串行,每个文件一次 vitest 启动,约 3 分钟)
//   npm run test:leaks -- weixin       # 只跑路径里含这个词的文件
//
// 纯巡检,退出码恒为 0:名单归 tests/main/test-temp-dir-hygiene.test.ts 管,这里只给出
// 「先迁谁」的实测依据。跑完会把留下的目录留在系统临时目录里(那正是被测行为)。
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allowlistedTestFiles, formatLeakReport, measureLeaks } from './lib/temp-leak-report.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const GATE = join(ROOT, 'tests', 'main', 'test-temp-dir-hygiene.test.ts')
const VITEST = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')

const result = measureLeaks({
  files: allowlistedTestFiles(readFileSync(GATE, 'utf8')),
  filter: process.argv.slice(2).filter((arg) => !arg.startsWith('-')),
  // 只数目录:同一段时间里别的程序往临时目录写文件,不应算到测试头上
  listDirs: () => readdirSync(tmpdir(), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  // 按前缀归因:别的程序同时在临时目录建目录时,只数这个文件自己的前缀
  readSource: (file) => readFileSync(join(ROOT, file), 'utf8'),
  run: (file) => {
    const out = spawnSync(process.execPath, [VITEST, 'run', file, '--reporter=dot'], {
      cwd: ROOT,
      stdio: 'ignore',
      timeout: 180_000,
      env: { ...process.env, CI: '1', NO_COLOR: '1' },
    })
    if (out.error) throw out.error
    if (out.status !== 0) {
      const error = new Error(`vitest ${out.status ?? out.signal}`)
      error.status = out.status
      error.signal = out.signal
      throw error
    }
  },
})
console.log(formatLeakReport(result))
