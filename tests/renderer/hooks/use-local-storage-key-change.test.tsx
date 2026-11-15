// =============================================================
// useLocalStorage — key 变化必须按新键重读
//
// 缺陷: useState(readValue) 只在首渲染取值,key 变化后内存仍是旧键值,
// setValue 会把旧值写进新键(串值)。契约: 换键即重读新键。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useLocalStorage } from '../../../src/renderer/hooks/useLocalStorage'

beforeEach(() => {
  window.localStorage.clear()
})

describe('useLocalStorage — 换键', () => {
  it('key 变化后读取新键的值,不携带旧键值', () => {
    window.localStorage.setItem('key-a', JSON.stringify('value-a'))
    window.localStorage.setItem('key-b', JSON.stringify('value-b'))
    const { result, rerender } = renderHook(({ k }) => useLocalStorage(k, 'default'), {
      initialProps: { k: 'key-a' },
    })
    expect(result.current[0]).toBe('value-a')
    rerender({ k: 'key-b' })
    expect(result.current[0]).toBe('value-b')
  })

  it('换到新键后 setValue 不污染旧键', () => {
    window.localStorage.setItem('key-a', JSON.stringify('value-a'))
    const { result, rerender } = renderHook(({ k }) => useLocalStorage(k, 'default'), {
      initialProps: { k: 'key-a' },
    })
    rerender({ k: 'key-b' })
    act(() => {
      result.current[1]('new-b')
    })
    expect(window.localStorage.getItem('key-b')).toBe(JSON.stringify('new-b'))
    expect(window.localStorage.getItem('key-a')).toBe(JSON.stringify('value-a'))
  })

  it('新键无值时回退默认值', () => {
    window.localStorage.setItem('key-a', JSON.stringify('value-a'))
    const { result, rerender } = renderHook(({ k }) => useLocalStorage(k, 'default'), {
      initialProps: { k: 'key-a' },
    })
    rerender({ k: 'key-empty' })
    expect(result.current[0]).toBe('default')
  })
})