// batch 122 — notificationStore 恢复不执行容量契约
// 文件头契约"上限 100 条",push/persist 均截断,loadPersisted 只过滤
// 字段类型不 slice;旧版本/异常写入超量后重启全量载入。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'ea.notifications.v1'

function seed(count: number) {
  const items = Array.from({ length: count }, (_, i) => ({
    id: `ntf-${i}`,
    title: `通知${i}`,
    createdAt: 1_000_000 + i,
    read: 'yes', // 脏布尔: 非 true 应归一 false
  }))
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
}

describe('notificationStore — 恢复容量与字段归一', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('超量持久化恢复截断到 100(缺陷形态: 全量载入)', async () => {
    seed(150)
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    expect(useNotificationStore.getState().notifications.length).toBe(100)
  })

  it('read 非布尔归一 false', async () => {
    seed(3)
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    for (const n of useNotificationStore.getState().notifications) {
      expect(n.read).toBe(false)
    }
  })

  it('合法少量恢复照常(回归锚)', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: 'a', title: 't', createdAt: 1, read: true }]),
    )
    const { useNotificationStore } = await import('../../../src/renderer/stores/notificationStore')
    const items = useNotificationStore.getState().notifications
    expect(items.length).toBe(1)
    expect(items[0]?.read).toBe(true)
  })
})