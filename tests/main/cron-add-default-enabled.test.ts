// batch 140 — cron add 缺省 enabled 契约漂移:任务创建成功却永不调度
// handler 注释承诺"缺省允许(服务层默认 enabled=true)"且校验放行缺省;
// 但 addTask 仅 {...task,id} 无默认,scheduleCronJob if(!task.enabled)return
// → enabled:undefined 任务静默停摆(batch76 空表达式停摆同后果)。

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmp = await vi.hoisted(async () => {
  const path = require('node:path') as typeof import('node:path')
  const { fileTmpDir } = await import('./helpers/temp-dir')
  return {
    dir: path.join(fileTmpDir(), `cron-default-enabled-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => tmp.dir, isPackaged: false },
  BrowserWindow: class {},
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ feishu: { bitableSync: { enabled: false, syncInterval: '0 */6 * * *' } } }),
  },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn().mockReturnValue('') },
}))
vi.mock('../../src/main/services/feishu-service', () => ({
  syncBitableNow: vi.fn().mockResolvedValue({ success: true }),
}))

const { cronService } = await import('../../src/main/services/cron-service')

// batch228: 文件级收尾先落定写盘(shutdown 会等在途的节流写盘);见 test-teardown-hygiene
afterAll(async () => {
  await cronService.shutdown()
})

describe('cronService.addTask — 缺省 enabled', () => {
  beforeAll(async () => {
    await fsp.mkdir(tmp.dir, { recursive: true })
  })
  afterAll(async () => {
    await fsp.rm(tmp.dir, { recursive: true, force: true }).catch(() => {})
    vi.restoreAllMocks()
  })
  beforeEach(() => {
    for (const t of cronService.listTasks()) cronService.removeTask(t.id)
  })

  it('缺省 enabled 默认 true(缺陷形态: undefined 静默停摆)', () => {
    const id = cronService.addTask({
      name: '缺省启用',
      agentId: 'agent-1',
      expression: '0 9 * * *',
      prompt: 'do something',
      modelTier: 'low_cost',
    } as never)
    const task = cronService.listTasks().find((t) => t.id === id)
    expect(task?.enabled).toBe(true)
  })

  it('显式 enabled:false 保留(回归锚)', () => {
    const id = cronService.addTask({
      name: '显式禁用',
      agentId: 'agent-1',
      expression: '0 9 * * *',
      prompt: 'do something',
      enabled: false,
      modelTier: 'low_cost',
    })
    const task = cronService.listTasks().find((t) => t.id === id)
    expect(task?.enabled).toBe(false)
  })

  it('显式 enabled:true 照常(回归锚)', () => {
    const id = cronService.addTask({
      name: '显式启用',
      agentId: 'agent-1',
      expression: '0 9 * * *',
      prompt: 'do something',
      enabled: true,
      modelTier: 'low_cost',
    })
    const task = cronService.listTasks().find((t) => t.id === id)
    expect(task?.enabled).toBe(true)
  })
})