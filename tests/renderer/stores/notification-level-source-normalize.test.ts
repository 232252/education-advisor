// batch 127 — 通知恢复未归一 level/source,通知中心渲染崩溃
// filter 只查 id/title/createdAt,map 只归一 read/message(batch125);
// level/source 脏值原样通过,NotificationPanel LEVEL_ICON[n.level] 取到
// undefined 渲染 undefined 组件 React 抛错整面板崩。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'ea.notifications.v1'

describe('notificationStore — level/source 归一', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('脏 level 归一 info(缺陷形态: undefined 组件渲染崩)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, level: 'bogus', source: 'agent' }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    expect(useNotificationStore.getState().notifications[0]?.level).toBe('info')
  })

  it('缺失 level/source 归一默认值', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{ id: 'a', title: 't', createdAt: 1 }]))
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const n = useNotificationStore.getState().notifications[0]
    expect(n?.level).toBe('info')
    expect(n?.source).toBe('system')
  })

  it('脏 source 归一 system', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, level: 'error', source: 'evil' }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const n = useNotificationStore.getState().notifications[0]
    expect(n?.source).toBe('system')
    expect(n?.level).toBe('error')
  })

  it('合法值保留(回归锚)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, level: 'warning', source: 'cron' }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const n = useNotificationStore.getState().notifications[0]
    expect(n?.level).toBe('warning')
    expect(n?.source).toBe('cron')
  })

  it('批改来源(批完汇报)重启后保留, 不被归一成 system', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, level: 'success', source: 'grading' }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const n = useNotificationStore.getState().notifications[0]
    expect(n?.level).toBe('success')
    expect(n?.source).toBe('grading')
  })
})