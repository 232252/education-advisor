// =============================================================
// batch 103 — 班级 CRUD IPC 漏失效 agent 班级上下文缓存
// 仅 eaa class-tools 调 invalidateClassContextCache;UI 改名/存档/
// 删班后 class-context 5 分钟 TTL 内仍向 system prompt 注入旧班名/
// 人数,Agent 答"我们班"锚定错班。
// 契约: create/update/archive/restore/delete 成功后上下文缓存失效,
// 下次 getClassContext 反映新数据。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  delete: vi.fn(),
  execute: vi.fn(),
  getConfig: vi.fn(),
}))

vi.mock('../../src/main/services/class-service', () => ({
  classService: {
    list: mocks.list,
    create: mocks.create,
    update: mocks.update,
    archive: mocks.archive,
    restore: mocks.restore,
    delete: mocks.delete,
  },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute, getDataDir: () => '/tmp/class-crud-ctx' },
}))
vi.mock('../../src/main/services/academic-service', () => ({
  academicService: { getConfig: mocks.getConfig },
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/class-crud-ctx' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { registerClassCrudHandlers } = await import('../../src/main/ipc/class/crud-handlers')
const { invokeRegisteredHandler } = await import('../../src/main/ipc/handle')
const { getClassContext, invalidateClassContextCache } = await import(
  '../../src/main/services/agent/class-context'
)

const event = {} as never
const CLS = { id: 'c1', class_id: 'G7-3', name: '七年级3班', grade: '七年级', archived: 0 }

beforeEach(() => {
  vi.clearAllMocks()
  invalidateClassContextCache()
  mocks.list.mockReturnValue([CLS])
  mocks.execute.mockResolvedValue({ success: true, data: { students: [] } })
  mocks.getConfig.mockResolvedValue({ subjects: [] })
  registerClassCrudHandlers()
})

describe('班级 CRUD — 上下文缓存写后失效', () => {
  it('update 改名后 getClassContext 反映新班名(缺陷形态: 5分钟旧值)', async () => {
    expect((await getClassContext())?.className).toBe('七年级3班')
    mocks.update.mockReturnValue({ success: true })
    mocks.list.mockReturnValue([{ ...CLS, name: '七年级4班' }])
    const r = (await invokeRegisteredHandler('class:update', event, ['c1', { name: '七年级4班' }])) as {
      success: boolean
    }
    expect(r.success).toBe(true)
    expect((await getClassContext())?.className).toBe('七年级4班')
  })

  it('archive 后上下文不再注入该班', async () => {
    expect(await getClassContext()).toBeTruthy()
    mocks.archive.mockReturnValue({ success: true })
    mocks.list.mockReturnValue([{ ...CLS, archived: 1 }])
    await invokeRegisteredHandler('class:archive', event, ['c1'])
    expect(await getClassContext()).toBeNull()
  })

  it('create 后上下文反映新班', async () => {
    mocks.list.mockReturnValue([])
    expect(await getClassContext()).toBeNull()
    mocks.create.mockReturnValue({ success: true })
    mocks.list.mockReturnValue([CLS])
    await invokeRegisteredHandler('class:create', event, [{ name: '七年级3班' }])
    expect((await getClassContext())?.className).toBe('七年级3班')
  })

  it('失败写不失效(回归锚: 缓存仍命中)', async () => {
    expect((await getClassContext())?.className).toBe('七年级3班')
    mocks.update.mockReturnValue({ success: false, error: 'not found' })
    mocks.list.mockReturnValue([{ ...CLS, name: '不应出现' }])
    await invokeRegisteredHandler('class:update', event, ['ghost', { name: 'x' }])
    expect((await getClassContext())?.className).toBe('七年级3班')
  })
})
