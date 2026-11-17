// =============================================================
// batch 93 — cron:update 非字符串 expression 穿透校验
// handler 仅 typeof==='string' 才校验(无 else 拒绝) → service.updateTask
// 先 unschedule 再 Object.assign 再 schedule,node-cron validate(42) 对
// 非字符串直接 throw → 任务已被毁: enabled=true 永不调度,脏 expression
// 落盘后重启恢复侧校验失败静默丢弃任务。
// 契约: 非字符串表达式在 handler 拒绝,任务表达式与调度原样保留。
// =============================================================

import fsp from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeWindow } from './helpers/electron-ipc'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const dir = `${tmpBase}${sep}cron-expr-type-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    tmpDir: dir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return dir
      throw new Error(`Unexpected path: ${name}`)
    }),
    webContentsSend: vi.fn(),
    hasAgent: vi.fn(() => true),
  }
})
const tmpDir = mocks.tmpDir

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ general: { schedulerEnabled: true } }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn(() => '') },
}))
vi.mock('../../src/main/services/feishu-service', () => ({
  syncBitableNow: vi.fn(async () => ({ success: true })),
}))
vi.mock('../../src/main/services/agent-service', () => ({
  agentService: { hasAgent: mocks.hasAgent },
}))

import * as IPC from '../../src/shared/ipc-channels'
import { invokeRegisteredHandler } from '../../src/main/ipc/handle'
import { registerCronHandlers } from '../../src/main/ipc/cron-handlers'
import { cronService } from '../../src/main/services/cron-service'

const fakeEvent = {} as never

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  registerCronHandlers(makeFakeWindow(mocks.webContentsSend))
})
afterAll(async () => {
  await cronService.shutdown()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  vi.restoreAllMocks()
})
beforeEach(() => {
  for (const t of cronService.listTasks()) cronService.removeTask(t.id)
})

function addTask(name: string): string {
  return cronService.addTask({
    name,
    agentId: 'test-agent',
    expression: '0 9 * * *',
    prompt: '运行',
    enabled: true,
    modelTier: 'low_cost',
  })
}

describe('cron:update — 非字符串表达式拒绝且不毁任务', () => {
  it.each([
    ['数字', 42],
    ['null', null],
    ['布尔', true],
    ['对象', { cron: '0 9 * * *' }],
  ])('expression 为 %s → success:false,任务表达式原样', async (_label, badValue) => {
    const id = addTask(`类型穿透-${_label}`)
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_UPDATE, fakeEvent, [
      id,
      { expression: badValue },
    ])) as { success: boolean }
    expect(r.success).toBe(false)
    const task = cronService.listTasks().find((t) => t.id === id)
    expect(task?.expression).toBe('0 9 * * *')
    expect(task?.enabled).toBe(true)
  })

  it('合法字符串更新照常(回归锚)', async () => {
    const id = addTask('合法更新')
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_UPDATE, fakeEvent, [
      id,
      { expression: '30 8 * * *' },
    ])) as { success: boolean }
    expect(r.success).toBe(true)
    expect(cronService.listTasks().find((t) => t.id === id)?.expression).toBe('30 8 * * *')
  })

  it('不含 expression 的补丁照常(回归锚)', async () => {
    const id = addTask('改名')
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_UPDATE, fakeEvent, [
      id,
      { name: '新名字' },
    ])) as { success: boolean }
    expect(r.success).toBe(true)
    expect(cronService.listTasks().find((t) => t.id === id)?.name).toBe('新名字')
  })
})
