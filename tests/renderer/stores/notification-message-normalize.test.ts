// batch 125 — 通知恢复未归一 message 字段,对象消息渲染崩溃
// filter 只查 id/title/createdAt,message:{} 脏数据通过;
// NotificationPanel {n.message} 渲染对象 → React 抛错整个通知中心崩。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'ea.notifications.v1'

describe('notificationStore — message 字段归一', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('对象 message 归一为 undefined(缺陷形态: 渲染崩溃)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, message: { evil: true } }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const n = useNotificationStore.getState().notifications[0]
    expect(n?.message === undefined || typeof n?.message === 'string').toBe(true)
  })

  it('数字 message 同样归一', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, message: 42 }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const n = useNotificationStore.getState().notifications[0]
    expect(n?.message === undefined || typeof n?.message === 'string').toBe(true)
  })

  it('合法字符串 message 保留(回归锚)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, message: '详情文本', read: true }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const n = useNotificationStore.getState().notifications[0]
    expect(n?.message).toBe('详情文本')
  })
})