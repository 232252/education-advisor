#!/usr/bin/env node
// =============================================================
// scripts/verify-dsh-boot.mjs
// 打包产物的 dsh 启动门禁:解压后的运行时闭包 + 随包 Node,真实拉起 sdk profile 与 IM web 宿主,
// 再在真实浏览器里把连接中心面板按路径点一遍(batch222),最后在产物上跑一轮真实的 agent 循环(batch225)。
//
//   npm run verify:dsh:boot -- release-v11/win-unpacked
//
// 门禁本体是 tests/main/dsh-dist-boot.test.ts(默认跳过 —— 它要 import 生产的 TS 模块,只能在 vitest 里跑)。
//   ① sdk profile 完成 initialize 握手;② IM web 宿主拿到带 token 的地址、根页面取得到;
//   ③ 面板探针(scripts/lib/im-panel-probe.mjs):仓库里的 Electron 开隐藏窗口,逐个点入口 / 手动接入 /
//      每个频道 / 设置页,页面文字与零报错由 judgePanel 判定。打包时官方界面包只留连接中心用得到的 9 个,
//      「面板还能不能用」只有这一步看得见。
//   ④ agent 循环纯文本一轮、⑤ 模型点一个随包的技能(scripts/lib/fake-model-server.mjs 起本地假模型服务,
//      OpenAI 兼容、不联网、不耗 token;判定在 scripts/lib/dsh-agent-turn-driver.cjs 的 judgeTurn)。
//      教师对话那条路 —— 系统提示拼装、工具表、模型请求、流式事件、工具执行 —— 只有这两步在产物上真跑过。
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
