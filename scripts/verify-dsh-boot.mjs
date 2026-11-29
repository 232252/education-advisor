#!/usr/bin/env node
// =============================================================
// scripts/verify-dsh-boot.mjs
// 打包产物的 dsh 启动门禁:解压后的运行时闭包 + 随包 Node,真实拉起 sdk profile 与 IM web 宿主。
//
//   npm run verify:dsh:boot -- release-v11/win-unpacked
//
// 门禁本体是 tests/main/dsh-dist-boot.test.ts(默认跳过 —— 它要 import 生产的 TS 模块,只能在 vitest 里跑)。
// 这里把产物目录交给它(EA_DSH_DIST),并经由私有临时目录的包装脚本起 vitest:dsh 子进程会往临时目录
// 建东西,不该落在真实的系统临时目录里。产物不完整时直接失败,不让用例以「跳过」收场。
// 退出码: 0 通过 / 1 门禁红 / 2 用法或产物问题
// =============================================================

import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bootGateDist } from './lib/dsh-boot-gate.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const gate = bootGateDist(process.argv.slice(2))
if (!gate.ok) {
  console.error(`[dsh-boot] ${gate.error}`)
  process.exit(2)
}
console.log(`[dsh-boot] 打包产物的 dsh 启动门禁:${gate.dist}`)
const out = spawnSync(
  process.execPath,
  [join(ROOT, 'scripts', 'test-private-tmp.mjs'), 'run', 'tests/main/dsh-dist-boot.test.ts'],
  { cwd: ROOT, stdio: 'inherit', env: { ...process.env, EA_DSH_DIST: gate.dist } },
)
process.exit(out.status ?? 1)
