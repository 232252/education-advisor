#!/usr/bin/env node
// =============================================================
// scripts/trace-net — 单元测试「是否触真实外网」巡检
// (docs/QUALITY_PLAYBOOK.md §1.15)
//
// 用法:
//   npm run test:nettrace                         # 全量跑测,打印所有非回环出站连接
//   node scripts/trace-net.cjs -- <vitest 参数>    # 例:node scripts/trace-net.cjs -- tests/main/channels
//   node scripts/trace-net.cjs <vitest 参数>
//
// 原理:覆写 net.Socket.prototype.connect —— 所有出站 TCP(https / tls / ws /
//      fetch 都落在它上面)都经过这里。目标不是回环地址时,同步打印
//      `[NET-TRACE] host:port` 与调用栈,进程退出前按主机汇总。
//
// 为什么要它:单测里触外网会让结果依赖网络(随机红 / 超时波动),且只桩 fetch
//      拦不住 WebSocket。本仓库 batch197 就是这样让全量退出码为 1 的。
//
// 注意:
//   - 以 `--require <本文件绝对路径>` 注入被测进程。**必须绝对路径**:被测代码
//     spawn 的子进程会换 cwd,相对路径会让它们找不到 preload 而崩溃
//     (表现为无关用例失败)。
//   - 只观察、不拦截:连接照常建立。是否触网由人判断,本脚本不改变 vitest 退出码。
//   - 省略 host 的本机连接(http 默认 localhost)与命名管道在汇总里并入 <local>。
//   - EA_TRACE_NET_DRY_RUN=1:只打印、不真正建连(仅供本脚本自测使用,保证自测零出网)。
// =============================================================

'use strict'

const net = require('node:net')

/** 回环 / 未指定主机(本机)。IPv4 回环 + localhost + IPv6 回环 + IPv4 映射回环 + 0.0.0.0 + 空 */
const LOCAL_RE =
  /^(?:127\.\d{1,3}(?:\.\d{1,3}){2}|localhost|::1|0:0:0:0:0:0:0:1|::ffff:127\.\d{1,3}(?:\.\d{1,3}){2}|0\.0\.0\.0|)$/i

const DRY_RUN = process.env.EA_TRACE_NET_DRY_RUN === '1'

/** 每个进程/线程自己的一份汇总(退出时打印) */
const summary = new Map()

function recordHost(host) {
  const key = LOCAL_RE.test(host) ? '<local>' : host
  summary.set(key, (summary.get(key) ?? 0) + 1)
  return key
}

function install() {
  if (net.Socket.prototype.connect.__traceNetInstalled) return
  const origConnect = net.Socket.prototype.connect
  const tracedConnect = function tracedConnect(...args) {
    // net.connect(options) / http.get() 经 Agent 走 net.createConnection 时,
    // 传入的是 normalizeArgs 归一化后的 [options, cb] 数组(单参);其余调用方
    // 直接传 options 对象。不展开数组会读不到 host,把明文 HTTP 外网连接全漏成本机。
    const first = Array.isArray(args[0]) ? args[0][0] : args[0]
    let host = ''
    let port = ''
    if (first && typeof first === 'object') {
      if (first.path) {
        host = ''
        port = String(first.path)
      } else {
        host = String(first.host ?? first.hostname ?? '')
        port = String(first.port ?? '')
      }
    } else {
      port = String(first ?? '')
      host = String(args[1] ?? '')
    }
    const key = recordHost(host)
    if (key !== '<local>') {
      const stack = new Error('connect')
        .stack.split('\n')
        .slice(3, 18)
        .map((l) => l.trim())
        .filter((l) => l && !/node:internal/.test(l))
      process.stderr.write(`\n[NET-TRACE] ${host}:${port}\n    ${stack.join('\n    ')}\n`)
    }
    if (DRY_RUN) return this
    return origConnect.apply(this, args)
  }
  tracedConnect.__traceNetInstalled = true
  net.Socket.prototype.connect = tracedConnect
  process.on('exit', () => {
    if (summary.size === 0) return
    const total = [...summary.values()].reduce((a, b) => a + b, 0)
    const external = [...summary.entries()].filter(([k]) => k !== '<local>')
    process.stderr.write(
      `\n[NET-TRACE] 连接汇总: 共 ${total} 次,其中外网 ${external.reduce((a, [, n]) => a + n, 0)} 次${
        external.length ? ` → ${external.map(([h, n]) => `${h} ×${n}`).join(', ')}` : ''
      }\n`,
    )
  })
}

function runVitest(args) {
  const { spawnSync } = require('node:child_process')
  const path = require('node:path')
  // vitest 的 bin 入口(不依赖 npx —— npx 遇到未安装命令会挂起等交互)
  const pkgDir = path.dirname(require.resolve('vitest/package.json'))
  const pkg = require('vitest/package.json')
  const bin = path.join(pkgDir, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.vitest)
  const preload = `--require=${__filename}`
  const env = {
    ...process.env,
    NODE_OPTIONS: process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ${preload}` : preload,
  }
  const result = spawnSync(process.execPath, [bin, ...args], { stdio: 'inherit', env })
  if (result.error) {
    process.stderr.write(`[NET-TRACE] 拉起 vitest 失败: ${result.error.message}\n`)
    return 1
  }
  return result.status ?? 1
}

install()

if (require.main === module) {
  const argv = process.argv.slice(2)
  const vitestArgs = argv[0] === '--' ? argv.slice(1) : argv
  if (vitestArgs.length === 0) vitestArgs.push('run')
  process.exitCode = runVitest(vitestArgs)
}

module.exports = { install }
