// =============================================================
// scripts/lib/dsh-boot-gate.mjs
//
// 打包产物的 dsh 启动门禁的入口逻辑:命令行参数 → tests/main/dsh-dist-boot.test.ts 要的产物目录。
// 门禁本体在那个用例里(它要 import 生产的 TS 模块,只能在 vitest 里跑);这里是可以单测的纯函数。
//
// 契约:
//   - BOOT_GATE_REQUIRED:门禁要用的产物内文件(相对产物目录,正斜杠);
//   - bootGateDist(argv, { cwd }):取 `--` 之后的第一个参数(没有 `--` 就取第一个)当产物目录,按 cwd(默认当前
//     工作目录)归一成绝对路径,并核对上面那些文件在不在。缺目录给用法提示,缺文件逐个点名 —— 都不让用例
//     以「跳过」收场。工作目录做成参数:用例里的临时目录和仓库可能不在同一个盘上(CI 的 Windows runner 是
//     D: 与 C:),拿 relative() 造不出相对路径,得把「产物所在目录」当工作目录传进来。
// =============================================================

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

/** 门禁要用的产物内文件(相对 <win-unpacked>)。与 tests/main/dsh-dist-boot.test.ts 的 required 一致。 */
export const BOOT_GATE_REQUIRED = [
  `resources/dsh-node/${process.platform === 'win32' ? 'node.exe' : 'node'}`,
  'resources/config/dsh-runtime.json',
  'resources/config/dsh-im.json',
  'resources/dsh-runtime/dsh-runtime.zip',
  'resources/dsh-im/dsh-im.zip',
  'resources/eaa-tools',
]

/**
 * @param {string[]} argv npm 脚本收到的参数(`npm run verify:dsh:boot -- <dir>` 会带一个 `--`)
 * @param {{ cwd?: string }} [options] 相对路径的基准目录,默认当前工作目录
 * @returns {{ ok: true, dist: string } | { ok: false, error: string }}
 */
export function bootGateDist(argv, { cwd = process.cwd() } = {}) {
  const at = argv.indexOf('--')
  const given = (at >= 0 ? argv[at + 1] : argv[0]) ?? ''
  if (!given.trim()) {
    return { ok: false, error: '用法: npm run verify:dsh:boot -- <win-unpacked 目录>(先 npm run package:installer)' }
  }
  // 子进程的 cwd 各不相同:相对路径交给随包 Node 时拉不起来,报的还是「spawn node.exe ENOENT」
  const dist = resolve(cwd, given.trim())
  const missing = BOOT_GATE_REQUIRED.filter((rel) => !existsSync(resolve(dist, rel)))
  if (missing.length > 0) {
    return { ok: false, error: `产物不完整(${dist}),缺:\n${missing.map((rel) => `  ${rel}`).join('\n')}` }
  }
  return { ok: true, dist }
}
