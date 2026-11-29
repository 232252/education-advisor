// =============================================================
// useLocateTarget — 从查询参数定位一条记录(全局搜索 / 通知 / 排行榜跳转)
// 覆盖: 找到 / 找不到 / 列表为空 / 还在加载 / 列表还没成功拿到过 /
//       不传 onMissing 时静默 / 回调每次渲染都是新函数时用的是最新一份
// =============================================================

import { createElement, type ReactNode } from 'react'
import { renderHook } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { useLocateTarget, type LocateTargetOptions } from '../../../src/renderer/hooks/useLocateTarget'

interface Item {
  id: string
}

const items: Item[] = [{ id: 'a1' }, { id: 'a2' }]

type Props = {
  url: string
  loading: boolean
  ready: boolean
  items: Item[]
  onMissing?: LocateTargetOptions<Item>['onMissing']
}

function setup(props: Props) {
  const onLocate = vi.fn()
  const utils = renderHook(
    ({ loading, ready, items: list, onMissing }: Props) => {
      const [searchParams] = useSearchParams()
      useLocateTarget({
        param: 'item_id',
        loading,
        ready,
        items: list,
        match: (item, targetId) => item.id === targetId,
        onLocate,
        onMissing,
      })
      return searchParams.toString()
    },
    {
      initialProps: props,
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(MemoryRouter, { initialEntries: [props.url] }, children),
    },
  )
  return { ...utils, onLocate }
}

describe('useLocateTarget', () => {
  it('没有这个参数:什么都不做', () => {
    const onMissing = vi.fn()
    const { onLocate, result } = setup({ url: '/?other=1', loading: false, ready: true, items, onMissing })
    expect(result.current).toBe('other=1')
    expect(onLocate).not.toHaveBeenCalled()
    expect(onMissing).not.toHaveBeenCalled()
  })

  it('找到了:交出那一条与定位那一刻的查询参数,并清掉参数', () => {
    const { onLocate, result } = setup({ url: '/?item_id=a2&tab=ai', loading: false, ready: true, items })
    expect(onLocate).toHaveBeenCalledTimes(1)
    expect(onLocate.mock.calls[0][0]).toEqual({ id: 'a2' })
    expect(onLocate.mock.calls[0][1].get('tab')).toBe('ai')
    expect(result.current).toBe('')
  })

  it('列表里有东西但没有这一条:onMissing 带上 id,并清掉参数', () => {
    const onMissing = vi.fn()
    const { result } = setup({ url: '/?item_id=gone', loading: false, ready: true, items, onMissing })
    expect(onMissing).toHaveBeenCalledTimes(1)
    expect(onMissing.mock.calls[0][0]).toBe('gone')
    expect(result.current).toBe('')
  })

  it('列表成功拿到了、是空的:同「没有这一条」', () => {
    const onMissing = vi.fn()
    const { result } = setup({ url: '/?item_id=a1', loading: false, ready: true, items: [], onMissing })
    expect(onMissing).toHaveBeenCalledTimes(1)
    expect(result.current).toBe('')
  })

  it('不传 onMissing:静默,参数照样清掉', () => {
    const { onLocate, result } = setup({ url: '/?item_id=gone', loading: false, ready: true, items })
    expect(onLocate).not.toHaveBeenCalled()
    expect(result.current).toBe('')
  })

  it('还在加载:不动;加载完再定位,只定位一次', () => {
    const onMissing = vi.fn()
    const { onLocate, result, rerender } = setup({
      url: '/?item_id=a1',
      loading: true,
      ready: true,
      items,
      onMissing,
    })
    expect(result.current).toBe('item_id=a1')
    expect(onLocate).not.toHaveBeenCalled()
    expect(onMissing).not.toHaveBeenCalled()

    rerender({ url: '/?item_id=a1', loading: false, ready: true, items, onMissing })
    expect(onLocate).toHaveBeenCalledTimes(1)
    expect(result.current).toBe('')
  })

  it('列表还没成功拿到过(拉取失败后的空列表):参数留着、不出声;拿到后再定位', () => {
    const onMissing = vi.fn()
    const { onLocate, result, rerender } = setup({
      url: '/?item_id=a1',
      loading: false,
      ready: false,
      items: [],
      onMissing,
    })
    expect(result.current).toBe('item_id=a1')
    expect(onLocate).not.toHaveBeenCalled()
    expect(onMissing).not.toHaveBeenCalled()

    rerender({ url: '/?item_id=a1', loading: false, ready: true, items, onMissing })
    expect(onLocate).toHaveBeenCalledTimes(1)
    expect(onLocate.mock.calls[0][0]).toEqual({ id: 'a1' })
    expect(result.current).toBe('')
  })

  it('调用点每次渲染传新函数:定位用的是最新的一份', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { result, rerender } = setup({
      url: '/?item_id=gone',
      loading: false,
      ready: false,
      items: [],
      onMissing: first,
    })
    rerender({ url: '/?item_id=gone', loading: false, ready: false, items: [], onMissing: second })
    rerender({ url: '/?item_id=gone', loading: false, ready: true, items: [], onMissing: second })

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    expect(result.current).toBe('')
  })
})
