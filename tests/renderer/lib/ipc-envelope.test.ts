// =============================================================
// ipc-envelope — 给 useMultiLoader fetcher 用的解包件:失败信封要 throw
//
// 缺陷形态:主进程的 handleIpc 把 handler 的抛错转成 { success:false, error },对渲染层来说
// 「失败」的正常形状就是失败信封。而五个 hook 的 fetcher 写的是
// `res.success && res.data ? res.data : 兜底`(或旧 unwrapApiData),把失败落成兜底值 ——
// useMultiLoader 只在 throw 时把 key 记进 errors,于是页面已有的「N 项数据加载失败」条
// 永远不出现,失败看起来和「没数据」一模一样。
// 契约:失败信封 → throw(带标签与原因);成功但没有 data → 兜底(合法的「没有」不算失败);
// 合法的 falsy 数据(0 / '' / false)照常返回。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  envelopeFailureText,
  IpcEnvelopeError,
  unwrapOrThrow,
} from '../../../src/renderer/lib/ipc-envelope'

describe('unwrapOrThrow', () => {
  it('失败信封 → throw,message 带标签与原因', () => {
    let caught: unknown
    try {
      unwrapOrThrow({ success: false, error: 'EAA 未就绪' }, [], 'stats')
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(IpcEnvelopeError)
    expect((caught as Error).message).toBe('stats: EAA 未就绪')
    expect((caught as IpcEnvelopeError).label).toBe('stats')
  })

  it('失败信封没有 error 时退到 stderr,再没有就说明未给出原因', () => {
    expect(() => unwrapOrThrow({ success: false, stderr: 'boom' }, [], 'x')).toThrow('x: boom')
    expect(() => unwrapOrThrow({ success: false }, [], 'x')).toThrow('x: 未给出原因')
  })

  it('成功但没有 data → 兜底(合法的「没有」不算失败)', () => {
    expect(unwrapOrThrow({ success: true }, 99, 'n')).toBe(99)
    expect(unwrapOrThrow({ success: true, data: null }, 'fb', 's')).toBe('fb')
    expect(unwrapOrThrow<string[]>({ success: true }, [], 'a')).toEqual([])
  })

  it('合法的 falsy 数据(0 / 空串 / false)照常返回,不落兜底', () => {
    expect(unwrapOrThrow({ success: true, data: 0 }, 99, 'n')).toBe(0)
    expect(unwrapOrThrow({ success: true, data: '' }, 'fb', 's')).toBe('')
    expect(unwrapOrThrow({ success: true, data: false }, true, 'b')).toBe(false)
  })

  it('成功且有数据 → 原样返回', () => {
    expect(unwrapOrThrow({ success: true, data: [1, 2] }, [], 'a')).toEqual([1, 2])
    expect(unwrapOrThrow({ success: true, data: { a: 1 } }, {}, 'o')).toEqual({ a: 1 })
  })
})

describe('envelopeFailureText', () => {
  it('按 data → stderr → error → message 取第一个非空字符串', () => {
    expect(envelopeFailureText({ data: 'd', stderr: 's', error: 'e', message: 'm' })).toBe('d')
    expect(envelopeFailureText({ stderr: 's', error: 'e', message: 'm' })).toBe('s')
    expect(envelopeFailureText({ error: 'e', message: 'm' })).toBe('e')
    expect(envelopeFailureText({ message: 'm' })).toBe('m')
  })

  it('空串与空白串都不算原因', () => {
    expect(envelopeFailureText({ error: '', message: '   ' }, 'none')).toBe('none')
  })

  it('都没有 → fallback(默认空串)', () => {
    expect(envelopeFailureText({}, 'none')).toBe('none')
    expect(envelopeFailureText({})).toBe('')
  })
})
