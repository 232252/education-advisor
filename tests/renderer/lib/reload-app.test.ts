// =============================================================
// batch 170 — lib/reload-app(错误边界的"重新加载"出口)
//
// App 级 ErrorBoundary 出错会连 Router 一起替换,教师没有任何导航手段;
// 确定性错误下"重试"只会反复回到错误页。重新加载出口必须:
//   1. 正常环境调用 location.reload;
//   2. 受限环境(webview/测试沙箱)reload 不可用或抛错时,退回兜底动作,
//      绝不让点击变成未捕获异常。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import { reloadRendererApp } from '../../../src/renderer/lib/reload-app'

describe('reloadRendererApp', () => {
  it('正常环境:调用注入的重载,不触发兜底', () => {
    const reload = vi.fn()
    const fallback = vi.fn()
    reloadRendererApp(fallback, reload)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(fallback).not.toHaveBeenCalled()
  })

  it('reload 抛错(受限环境):退回兜底,不向外抛', () => {
    const fallback = vi.fn()
    expect(() =>
      reloadRendererApp(fallback, () => {
        throw new Error('reload not allowed')
      }),
    ).not.toThrow()
    expect(fallback).toHaveBeenCalledTimes(1)
  })
})
