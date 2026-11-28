// =============================================================
// batch 197 — scripts/trace-net.cjs 冒烟测试(单测"是否触外网"巡检工具)
//
// 契约:
//   1. 各建连入口(net.connect / http / https / tls / 端口+主机两参形态)的目标
//      主机都读得到,非回环目标同步打印 [NET-TRACE] 与调用栈,退出时按主机汇总;
//   2. 回环 / 省略 host 的本机连接不打印追踪行(不制造噪音);
//   3. 非干跑模式下只观察不拦截:真正的 connect 照常执行;
//   4. 重复加载不叠加补丁。
//
// 零出网:追踪用例全部开 EA_TRACE_NET_DRY_RUN=1(只打印不建连);"不拦截"用例
// 连的是不存在的命名管道(本机 IPC,真实 connect 执行后报 ENOENT)。
// =============================================================

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SCRIPT = path.join(process.cwd(), 'scripts', 'trace-net.cjs')

function runTraced(code: string, dryRun = true): { status: number | null; stderr: string } {
  const env = { ...process.env, NODE_OPTIONS: '' }
  if (dryRun) env.EA_TRACE_NET_DRY_RUN = '1'
  else delete env.EA_TRACE_NET_DRY_RUN
  const result = spawnSync(process.execPath, [`--require=${SCRIPT}`, '-e', code], {
    encoding: 'utf8',
    timeout: 30_000,
    env,
  })
  return { status: result.status, stderr: result.stderr ?? '' }
}

describe('scripts/trace-net.cjs', () => {
  it('非回环目标: 打印 [NET-TRACE] host:port 与调用栈,退出时汇总', () => {
    const { status, stderr } = runTraced(`
      const net = require('node:net')
      const s = net.connect({ host: '203.0.113.1', port: 9 })
      s.on('error', () => {})
      s.destroy()
      process.exit(0)
    `)
    expect(status).toBe(0)
    expect(stderr).toContain('[NET-TRACE] 203.0.113.1:9')
    // 调用栈指向发起连接的代码,而不是 node 内部帧
    expect(stderr).toContain('[eval]')
    expect(stderr).toMatch(/连接汇总: 共 1 次,其中外网 1 次 → 203\.0\.113\.1 ×1/)
  })

  it('各建连入口都读得到目标主机(net.connect / http / https / tls / 端口+主机 两参形态)', () => {
    // 自测首版在这里抓到工具自己的 bug:net.connect(options) 与 http.get() 经
    // Agent 传入的是归一化数组 [options, cb],按对象读 host 会把明文 HTTP 外网
    // 连接全漏成本机连接。
    const { status, stderr } = runTraced(`
      const http = require('node:http')
      const https = require('node:https')
      const tls = require('node:tls')
      http.get({ host: '203.0.113.1', port: 9 }).on('error', () => {})
      https.get({ host: '203.0.113.2', port: 9 }).on('error', () => {})
      tls.connect({ host: '203.0.113.3', port: 9 }).destroy()
      const s = new (require('node:net').Socket)()
      s.connect(9, '203.0.113.4')
      s.on('error', () => {})
      s.destroy()
      setImmediate(() => process.exit(0))
    `)
    expect(status).toBe(0)
    for (const host of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4']) {
      expect(stderr, `缺少 ${host} 的追踪行`).toContain(`[NET-TRACE] ${host}:9`)
    }
    expect(stderr).toMatch(/连接汇总: 共 4 次,其中外网 4 次/)
  })

  it('回环 / 省略 host 的本机连接: 不打印追踪行,汇总里归入本机', () => {
    const { status, stderr } = runTraced(`
      const net = require('node:net')
      for (const opts of [{ host: '127.0.0.1', port: 9 }, { host: 'localhost', port: 9 }, { port: 9 }]) {
        const s = net.connect(opts)
        s.on('error', () => {})
        s.destroy()
      }
      process.exit(0)
    `)
    expect(status).toBe(0)
    expect(stderr).not.toMatch(/\[NET-TRACE\] \S+:\d+/)
    expect(stderr).toMatch(/连接汇总: 共 3 次,其中外网 0 次/)
  })

  it('非干跑: 只观察不拦截 —— 真正的 connect 照常执行(命名管道连不存在的路径 → ENOENT)', () => {
    const { status, stderr } = runTraced(
      `
      const net = require('node:net')
      const os = require('node:os')
      const path = require('node:path')
      const s = net.connect(path.join(os.tmpdir(), 'ea-trace-net-selftest-no-such-pipe'))
      s.on('error', (err) => {
        process.stdout.write('CODE=' + err.code)
        process.exit(err.code === 'ENOENT' ? 0 : 4)
      })
    `,
      false,
    )
    expect(status).toBe(0)
    expect(stderr).toMatch(/连接汇总: 共 1 次,其中外网 0 次/)
  })

  it('重复加载不叠加补丁(幂等)', () => {
    const { status } = runTraced(`require(${JSON.stringify(SCRIPT)})`)
    expect(status).toBe(0)
  })
})
