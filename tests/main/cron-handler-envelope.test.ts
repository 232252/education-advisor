// =============================================================
// batch 76 — cron 处理器两处缺陷
// ① runNow 执行失败仍恒真 success:true「completed」: executeCronTask
//    把失败吞为 lastStatus='error' 不抛错,handler 无条件 success:true →
//    前端信封检查永真,教师手动跑失败任务无任何提示。契约: 按 lastStatus 映射。
// ② update expression:'' 绕过校验: length>0 守卫跳过空串 → scheduleCronJob
//    cron.validate('') 失败静默 return 不注册 job,但 success:true。任务
//    enabled=true 却永不触发。契约: 空表达式拒绝。
// =============================================================

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeExecution } from './helpers/make'
import { makeFakeWindow } from './helpers/electron-ipc'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const dir = `${tmpBase}${sep}cron-handler-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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
  mocks.webContentsSend.mockClear()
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

describe('cron:run-now — 按执行结果映射信封', () => {
  it('agent 执行失败 → success:false(不再恒真 completed)', async () => {
    cronService.setAgentRunner(vi.fn(async () => makeExecution('test-agent', 'error', '')))
    const id = addTask('失败任务')
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_RUN_NOW, fakeEvent, [id])) as {
      success: boolean
    }
    expect(r.success).toBe(false)
  })

  it('agent 执行成功 → success:true(回归锚)', async () => {
    cronService.setAgentRunner(vi.fn(async () => makeExecution('test-agent', 'success', 'ok')))
    const id = addTask('成功任务')
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_RUN_NOW, fakeEvent, [id])) as {
      success: boolean
    }
    expect(r.success).toBe(true)
  })

  it('不存在的任务 → success:false(回归锚)', async () => {
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_RUN_NOW, fakeEvent, ['no-such'])) as {
      success: boolean
    }
    expect(r.success).toBe(false)
  })
})

describe('cron:update — 空表达式拒绝', () => {
  it('expression 空串 → success:false(不静默停摆)', async () => {
    const id = addTask('空表达式')
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_UPDATE, fakeEvent, [
      id,
      { expression: '' },
    ])) as { success: boolean }
    expect(r.success).toBe(false)
    // 任务表达式不被清空
    const task = cronService.listTasks().find((t) => t.id === id)
    expect(task?.expression).toBe('0 9 * * *')
  })

  it('合法表达式更新照常(回归锚)', async () => {
    const id = addTask('合法更新')
    const r = (await invokeRegisteredHandler(IPC.IPC_CRON_UPDATE, fakeEvent, [
      id,
      { expression: '30 8 * * *' },
    ])) as { success: boolean }
    expect(r.success).toBe(true)
    const task = cronService.listTasks().find((t) => t.id === id)
    expect(task?.expression).toBe('30 8 * * *')
  })
})