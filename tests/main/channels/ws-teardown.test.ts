// =============================================================
// batch 197 — 长连接 WebSocket 统一收尾(_shared/ws-teardown)
//
// 缺陷形态:企微/钉钉/QQ 三个长连接客户端都写成「removeAllListeners('error')
// 再 close()」。Node 的 EventEmitter 约定 'error' 事件没有监听器就直接抛出;
// 而 ws 在 close() 之后仍可能吐 error(关闭握手期对端重置 / 非法帧 / TLS 中断)。
// 后果:关闭期的错误变成 uncaughtException —— 主进程靠全局兜底吞掉(状态未
// 定义),vitest 直接判红(本机网络下全量随机红,海外 CI 却绿)。
//
// 契约:收尾后的 socket 上**任何时刻**都恰有一个 no-op error 汇。
// =============================================================

import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

import {
  detachAndCloseWs,
  ensureWsErrorSink,
} from '../../../src/main/services/channels/adapters/_shared/ws-teardown'

class FakeWs extends EventEmitter {
  closedWith: unknown[] | null = null
  close(...args: unknown[]): void {
    this.closedWith = args
  }
}

describe('ws-teardown — ensureWsErrorSink', () => {
  it('没有任何 error 监听 → 挂上一个 no-op 汇,之后打 error 不抛', () => {
    const ws = new FakeWs()
    expect(ws.listenerCount('error')).toBe(0)
    // 旧实现的缺陷形态:error 无监听即抛(未捕获异常)
    expect(() => ws.emit('error', new Error('late frame'))).toThrow('late frame')

    ensureWsErrorSink(ws)
    expect(ws.listenerCount('error')).toBe(1)
    expect(() => ws.emit('error', new Error('late frame'))).not.toThrow()
  })

  it('已有业务 error 处理器 → 被替换成单个 no-op 汇(收尾后不再触发业务回调)', () => {
    const ws = new FakeWs()
    const business = vi.fn()
    ws.on('error', business)
    ws.on('error', business)

    ensureWsErrorSink(ws)
    expect(ws.listenerCount('error')).toBe(1)
    ws.emit('error', new Error('late'))
    expect(business).not.toHaveBeenCalled()
  })

  it('重复调用不会叠加监听(幂等)', () => {
    const ws = new FakeWs()
    ensureWsErrorSink(ws)
    ensureWsErrorSink(ws)
    expect(ws.listenerCount('error')).toBe(1)
  })

  it('实现不支持 removeAllListeners(只有 on)→ 至少挂上 error 汇,不抛', () => {
    const ws = new FakeWs()
    Object.defineProperty(ws, 'removeAllListeners', { value: undefined, configurable: true })
    expect(() => ensureWsErrorSink(ws)).not.toThrow()
    expect(() => ws.emit('error', new Error('late'))).not.toThrow()
  })
})

describe('ws-teardown — detachAndCloseWs', () => {
  it('摘掉 open/message/close 业务监听,挂 error 汇,再带码关闭', () => {
    const ws = new FakeWs()
    const onOpen = vi.fn()
    const onMessage = vi.fn()
    const onClose = vi.fn()
    ws.on('open', onOpen)
    ws.on('message', onMessage)
    ws.on('close', onClose)

    detachAndCloseWs(ws, 1000, 'client-stop')

    expect(ws.listenerCount('open')).toBe(0)
    expect(ws.listenerCount('message')).toBe(0)
    expect(ws.listenerCount('close')).toBe(0)
    expect(ws.listenerCount('error')).toBe(1)
    expect(ws.closedWith).toEqual([1000, 'client-stop'])

    // close 之后到达的事件一律无效:不抛、不触发业务回调
    ws.emit('open')
    ws.emit('message', Buffer.from('x'))
    ws.emit('close', 1000, Buffer.from(''))
    expect(() => ws.emit('error', new Error('late frame'))).not.toThrow()
    expect(onOpen).not.toHaveBeenCalled()
    expect(onMessage).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('缺省关闭码/原因 = 1000 / teardown', () => {
    const ws = new FakeWs()
    detachAndCloseWs(ws)
    expect(ws.closedWith).toEqual([1000, 'teardown'])
  })

  it('close() 抛错(已断开)被吞,且 error 汇已先挂好', () => {
    const ws = new FakeWs()
    ws.close = () => {
      throw new Error('socket was closed while not connected')
    }
    expect(() => detachAndCloseWs(ws)).not.toThrow()
    expect(ws.listenerCount('error')).toBe(1)
  })

  it('顺序保证:挂 error 汇在前、close 在后(close 同步吐 error 也不抛)', () => {
    const ws = new FakeWs()
    ws.close = () => {
      // 模拟 close() 同步触发一次 error
      ws.emit('error', new Error('sync during close'))
    }
    expect(() => detachAndCloseWs(ws)).not.toThrow()
  })
})
