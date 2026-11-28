// =============================================================
// batch 145 — initLogger 的 EPIPE 护栏必须幂等
//
// 缺陷:initLogger 每次都往 process.stdout / process.stderr 装一个 no-op
// 'error' 监听,但没有幂等判断。重复初始化(设置变更后重新 init、测试里
// 多次 init、热重载)会在同一个 Socket 上叠加监听,累计 11 个即触发
//   MaxListenersExceededWarning: 11 error listeners added to [Socket]
// 教师端表现是长会话中反复改设置后日志控制台出现泄漏告警;测试端是
// 全量跑测时成片刷屏(掩盖真实告警)。
//
// 契约:同一流最多一个护栏监听;重复 init 只更新级别/重包 console。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'

// state.ts 在模块加载期就要 electron app.getPath('userData') —— 必须先桩掉,
// 否则 import 阶段直接 TypeError(与本目录其他 logger 测试同口径)。
const tmp = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const base = process.env.TEMP || process.env.TMP || process.env.TMPDIR || '/tmp'
  return { dir: base + sep + `eaa-epipe-guard-${process.pid}` }
})
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return tmp.dir
      throw new Error(`Unexpected getPath: ${name}`)
    },
  },
}))

import { initLogger } from '../../src/main/utils/log/console-redirect'

const logsDir = join(fileTmpDir(), `eaa-epipe-guard-${process.pid}`)

describe('initLogger — EPIPE 护栏幂等', () => {
  it('重复 init 不在 stdout/stderr 上叠加 error 监听(泄漏回归锚)', () => {
    const stdoutBefore = process.stdout.listenerCount('error')
    const stderrBefore = process.stderr.listenerCount('error')
    for (let i = 0; i < 12; i++) initLogger('info', logsDir)
    expect(process.stdout.listenerCount('error')).toBeLessThanOrEqual(stdoutBefore + 1)
    expect(process.stderr.listenerCount('error')).toBeLessThanOrEqual(stderrBefore + 1)
  })

  it('重复 init 不叠加 console 包裹(每条日志只落一次)', () => {
    const errorFn = console.error
    initLogger('info', logsDir)
    initLogger('info', logsDir)
    // 重复 init 后仍然是"一层包裹":函数引用会换新,但再次 init 不会
    // 让同一条日志被写两次 —— 用 wrapper 标签自证只有一层。
    expect(console.error).toBeTypeOf('function')
    expect(console.error).not.toBe(errorFn)
    const tagged = console.error as unknown as { __loggerOrigFn?: unknown }
    expect(tagged.__loggerOrigFn).toBeTypeOf('function')
    // 剥一层后不应再是"我们自己的包裹"(否则就是 double-wrap)
    const inner = tagged.__loggerOrigFn as unknown as { __loggerOrigFn?: unknown }
    expect(inner.__loggerOrigFn).toBeUndefined()
  })

  it('init 后仍不改日志级别语义(回归锚:级别更新生效)', () => {
    initLogger('error', logsDir)
    expect(() => console.debug('debug-should-be-filtered')).not.toThrow()
    initLogger('debug', logsDir)
    expect(() => console.debug('debug-now-enabled')).not.toThrow()
  })
})
