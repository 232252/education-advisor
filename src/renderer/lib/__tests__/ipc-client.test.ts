// =============================================================
// ipc-client 测试 — getAPI / getErrorMessage
// 此前零覆盖。getErrorMessage 是纯函数,getAPI 验证 window.api 缺失抛错
// =============================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAPI, getErrorMessage, setWebApiOverride } from '../ipc-client'
import type { WindowAPI } from '../window-api'

afterEach(() => {
  setWebApiOverride(null)
  delete (window as unknown as { api?: unknown }).api
})

describe('getErrorMessage — 优先级', () => {
  it('data 为非空字符串时优先返回 data', () => {
    expect(getErrorMessage({ data: 'data error msg', stderr: 'stderr msg' })).toBe('data error msg')
  })

  it('data 为空字符串时回退到 stderr', () => {
    expect(getErrorMessage({ data: '', stderr: 'stderr msg' })).toBe('stderr msg')
  })

  it('data 为 null 时回退到 stderr', () => {
    expect(getErrorMessage({ data: null, stderr: 'stderr msg' })).toBe('stderr msg')
  })

  it('data 非 string 类型(对象)时回退到 stderr', () => {
    expect(getErrorMessage({ data: { code: 1 }, stderr: 'stderr msg' })).toBe('stderr msg')
  })

  it('data 和 stderr 都空时返回 fallback', () => {
    expect(getErrorMessage({ data: '', stderr: '' })).toBe('未知错误')
  })

  it('data 和 stderr 都 null/undefined 时返回自定义 fallback', () => {
    expect(getErrorMessage({ data: null, stderr: '' }, 'my fallback')).toBe('my fallback')
  })

  it('data 和 stderr 都缺失(空对象)时返回 fallback', () => {
    expect(getErrorMessage({}, 'none')).toBe('none')
  })

  it('data 为长字符串时完整返回', () => {
    const long = 'x'.repeat(1000)
    expect(getErrorMessage({ data: long, stderr: 'short' })).toBe(long)
  })

  // batch255:handleIpc 兜底的失败信封是 { success:false, error },个别 handler 用 message ——
  // 原来只认 data / stderr,主进程抛的错到提示里一律成「未知错误」
  it('data / stderr 都空时取 error(主进程 handleIpc 的失败信封)', () => {
    expect(getErrorMessage({ success: false, error: 'db locked' })).toBe('db locked')
  })

  it('error 也没有时取 message', () => {
    expect(getErrorMessage({ success: false, message: 'Agent not found: x' })).toBe(
      'Agent not found: x',
    )
  })

  it('error 与 stderr 同时有值时仍以 stderr 为先(原有优先级不变)', () => {
    expect(getErrorMessage({ stderr: 'raw stderr', error: 'wrapped' })).toBe('raw stderr')
  })

  it('四个字段都空时才返回 fallback', () => {
    expect(getErrorMessage({ data: '', stderr: '', error: '', message: '' }, 'none')).toBe('none')
  })
})

describe('getAPI — window.api 可用性', () => {
  it('Web 数据面覆盖原生 IPC，清空后回退 window.api', () => {
    const nativeApi = { eaa: {} } as unknown as WindowAPI
    const webApi = { eaa: {} } as unknown as WindowAPI
    ;(window as unknown as { api: WindowAPI }).api = nativeApi
    setWebApiOverride(webApi)
    expect(getAPI()).toBe(webApi)
    setWebApiOverride(null)
    expect(getAPI()).toBe(nativeApi)
  })

  it('window.api 存在时返回它', () => {
    const fakeApi = { eaa: {}, chat: {}, ai: {} }
    vi.stubGlobal('api', fakeApi)
    // jsdom 的 window.api 需要直接设置
    ;(window as unknown as { api: unknown }).api = fakeApi
    expect(getAPI()).toBe(fakeApi)
    delete (window as unknown as { api: unknown }).api
  })

  it('window.api 缺失时抛错', () => {
    delete (window as unknown as { api: unknown }).api
    expect(() => getAPI()).toThrow(/Host API/)
  })

  it('抛出的错误是描述性消息', () => {
    delete (window as unknown as { api: unknown }).api
    try {
      getAPI()
      expect.fail('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(Error)
      expect((e as Error).message).toContain('not installed')
    }
  })
})
