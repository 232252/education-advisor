// batch 131 — notificationStore 恢复 target 未归一(batch125/127 同函数漏网)
// ...n 透传 target:脏数据 target:1→navigate(1) 意外历史前进;
// target:true/{}→react-router 抛错崩面板。createdAt:NaN 也穿过 typeof 检查。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'ea.notifications.v1'

describe('notificationStore — target/createdAt 归一', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('数字 target 归一 undefined(缺陷形态: navigate(1) 历史前进)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, target: 1 }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    expect(useNotificationStore.getState().notifications[0]?.target).toBeUndefined()
  })

  it('对象 target 归一 undefined(缺陷形态: router 抛错)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, target: { path: '/x' } }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    expect(useNotificationStore.getState().notifications[0]?.target).toBeUndefined()
  })

  it('非 / 开头字符串 target 归一 undefined', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, target: 'javascript:alert(1)' }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    expect(useNotificationStore.getState().notifications[0]?.target).toBeUndefined()
  })

  it('合法路由 target 保留(回归锚)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, target: '/students' }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    expect(useNotificationStore.getState().notifications[0]?.target).toBe('/students')
  })

  it('createdAt NaN 整条过滤(缺陷形态: 穿过 typeof 检查)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { id: 'a', title: 't', createdAt: Number.NaN },
        { id: 'b', title: 't2', createdAt: 2 },
      ]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const items = useNotificationStore.getState().notifications
    expect(items.length).toBe(1)
    expect(items[0]?.id).toBe('b')
  })
})