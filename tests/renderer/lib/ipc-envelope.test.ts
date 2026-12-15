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
// arrayOrThrow(2026-12-15)给「成功是裸数组」的 IPC 用:数组原样给, 失败信封转成失败。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  arrayOrThrow,
  envelopeFailureText,
  failureReason,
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

describe('arrayOrThrow — 成功是裸数组、失败是信封的结果', () => {
  // 缺陷形态(2026-12-15): ai:list-providers 在处理端兜底成 `() => []`, 失败到页面上就是
  // 「没有匹配的服务商」。现在处理端回失败信封, 渲染层在这里把它转成失败。
  it('数组: 原样返回(连引用都不换)', async () => {
    const list = [{ id: 'deepseek' }]
    await expect(arrayOrThrow(Promise.resolve(list), 'ai:list-providers')).resolves.toBe(list)
    await expect(arrayOrThrow(Promise.resolve([]), 'x')).resolves.toEqual([])
  })

  it('失败信封: 转成 IpcEnvelopeError 抛出, message 带标签与原因', async () => {
    const call = arrayOrThrow(Promise.resolve({ success: false, error: '组件解压失败' }), 'ai:list-providers')
    await expect(call).rejects.toBeInstanceOf(IpcEnvelopeError)
    await expect(call).rejects.toThrow('ai:list-providers: 组件解压失败')
  })

  it('信封里 error 为空时退到 stderr / message, 都没有就说明未给出原因', async () => {
    await expect(arrayOrThrow(Promise.resolve({ success: false, stderr: 'boom' }), 'x')).rejects.toThrow('x: boom')
    await expect(arrayOrThrow(Promise.resolve({ success: false }), 'x')).rejects.toThrow('x: 未给出原因')
  })

  it('传输层自己抛错: 原样透传', async () => {
    const boom = new Error('WebUI connection closed')
    await expect(
      arrayOrThrow(Promise.reject(boom), 'ai:list-providers'),
    ).rejects.toBe(boom)
  })
})

describe('failureReason — 给界面看的「原因」', () => {
  it('信封错误: 取原因本身, 不带标签', () => {
    const err = new IpcEnvelopeError('ai:list-providers', {
      success: false,
      error: '模型运行组件没有准备好：组件压缩包校验失败',
    })
    expect(failureReason(err)).toBe('模型运行组件没有准备好：组件压缩包校验失败')
  })

  it('普通错误取 message; 字符串原样; 其它给兜底', () => {
    expect(failureReason(new Error('boom'))).toBe('boom')
    expect(failureReason('plain')).toBe('plain')
    expect(failureReason(undefined, '未知原因')).toBe('未知原因')
    expect(failureReason({})).toBe('')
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
