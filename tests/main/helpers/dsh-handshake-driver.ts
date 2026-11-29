// =============================================================
// 启动门禁第一步的驱动脚本 —— tests/main/dsh-dist-boot.test.ts 用随包 Node 把它当子进程跑。
//
// 从解压后的运行时闭包动态 import dsh-sdk-client，完成 initialize 握手（只握手、不发 prompt），
// 把 serverInfo 以一行 JSON 写到 stdout。与第四、五步的 scripts/lib/dsh-agent-turn-driver.cjs
// 同一个写法：CommonJS、用 new Function 动态 import（SDK 是 ESM-only，随包 Node 直接 require 不了）。
//
// 单独成模块是为了能测（batch235）：用一份假的 SDK 入口（helpers/fixtures/fake-sdk-entry.mjs）
// 把它当真脚本跑一遍，看得见它传给客户端的护栏时限、握手失败时会不会自己退出。
// 这里的字符串在子进程里执行：不要引用本模块作用域，要用的值都拼进字符串。
// =============================================================

import { createRequire } from 'node:module'
import { join } from 'node:path'

/** 护栏时限只有一份：与第四、五步的驱动脚本共用（按「机器压满时多久」定，见那边的注释）。 */
const { GATE_TIMEOUTS } = createRequire(import.meta.url)(
  join(import.meta.dirname, '..', '..', '..', 'scripts', 'lib', 'dsh-agent-turn-driver.cjs'),
) as { GATE_TIMEOUTS: { initializeTimeoutMs: number; requestTimeoutMs: number } }

/**
 * 在随包 Node 里跑的一段 CommonJS。argv：sdkEntry dshBin dshHome cwd。
 * 退出码 0 成功 / 1 失败。握手失败也要关客户端：它拉起的子进程还活着时事件循环排不空，
 * 进程会一直挂到外层的护栏才被杀（门禁的护栏是 170 秒）。
 */
export const HANDSHAKE_DRIVER = `
const { pathToFileURL } = require('node:url')
const [sdkEntry, dshBin, dshHome, cwd] = process.argv.slice(2)
const dynamicImport = new Function('specifier', 'return import(specifier)')
dynamicImport(pathToFileURL(sdkEntry).href)
  .then(async (mod) => {
    const client = new mod.HarnessClient({ dshBin, dshHome, processCwd: cwd, ...${JSON.stringify(GATE_TIMEOUTS)} })
    try {
      const res = await client.initialize({ cwd, provider: 'deepseek-official', model: 'deepseek-v4-flash' })
      process.stdout.write(JSON.stringify(res.serverInfo))
    } finally {
      await client.close().catch(() => {})
    }
  })
  .catch((err) => {
    process.stderr.write(String((err && err.stack) || err))
    process.exitCode = 1
  })
`
