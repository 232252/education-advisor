import * as IPC from '@shared/ipc-channels'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ipcHandle: vi.fn(),
  fanout: vi.fn(),
  list: vi.fn(),
  decide: vi.fn(),
  remove: vi.fn(async () => {}),
  createApply: vi.fn(),
  labEnabled: true,
  // 申请变化 → 事件扇出:登记在替身服务上,由用例手动触发
  listeners: new Set<(event: unknown) => void>(),
}))

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: mocks.ipcHandle, on: vi.fn() } },
  }),
)
vi.mock('../../src/main/ipc/broadcast', () => ({ fanoutWebUi: mocks.fanout }))
vi.mock('../../src/main/services/remote-access', () => ({
  remoteAccessService: { createApply: mocks.createApply },
}))
vi.mock('../../src/main/services/lab/applications-service', () => ({
  labApplicationsService: {
    list: mocks.list,
    decide: mocks.decide,
    remove: mocks.remove,
    onChange: (listener: (event: unknown) => void) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    },
  },
}))
vi.mock('../../src/main/services/lab/lab-switch', () => ({
  requireLabEnabled: () => {
    if (!mocks.labEnabled) throw new Error('实验室已在设置里关闭。')
  },
}))

import { registerLabApplicationHandlers } from '../../src/main/ipc/lab-application-handlers'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>

function handlerFor(channel: string): Handler {
  const call = mocks.ipcHandle.mock.calls.find(([name]) => name === channel)
  if (!call) throw new Error(`handler not registered: ${channel}`)
  return call[1] as Handler
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.labEnabled = true
  registerLabApplicationHandlers()
})

describe('lab application IPC handlers', () => {
  it('列表原样返回服务给的申请;审批 / 删除要求 confirmed === true', async () => {
    const application = { id: 'apply-1', applicantName: '测试甲', status: 'pending' }
    mocks.list.mockResolvedValue([application])
    mocks.decide.mockResolvedValue({ ...application, status: 'approved' })
    await expect(handlerFor(IPC.IPC_LAB_APPLICATIONS)({})).resolves.toEqual({
      success: true,
      data: [application],
    })

    const decide = handlerFor(IPC.IPC_LAB_APPLICATION_DECIDE)
    await expect(decide({}, { id: 'apply-1', decision: 'approved' })).resolves.toMatchObject({
      success: false,
    })
    expect(mocks.decide).not.toHaveBeenCalled()
    await expect(
      decide({}, { id: 'apply-1', decision: 'approved', note: '周四可用', confirmed: true }),
    ).resolves.toEqual({ success: true, data: { ...application, status: 'approved' } })
    expect(mocks.decide).toHaveBeenCalledWith('apply-1', 'approved', '周四可用')

    const remove = handlerFor(IPC.IPC_LAB_APPLICATION_DELETE)
    await expect(remove({}, { id: 'apply-1' })).resolves.toMatchObject({ success: false })
    expect(mocks.remove).not.toHaveBeenCalled()
    await expect(remove({}, { id: 'apply-1', confirmed: true })).resolves.toEqual({
      success: true,
      data: { id: 'apply-1' },
    })
  })

  it('实验室关闭时拒绝签发申请链接,不去打扰远程访问;开着时返回中继签发的载荷', async () => {
    const share = handlerFor(IPC.IPC_LAB_APPLY_SHARE)
    mocks.labEnabled = false
    const rejected = (await share({})) as { success: boolean; error?: string }
    expect(rejected).toMatchObject({ success: false })
    expect(rejected.error).toContain('实验室已在设置里关闭')
    expect(mocks.createApply).not.toHaveBeenCalled()

    mocks.labEnabled = true
    const payload = { v: 1, relay: 'https://relay.example', deviceId: 'device-1', code: 'apply-code', exp: 1893456000 }
    mocks.createApply.mockResolvedValue(payload)
    await expect(share({})).resolves.toEqual({ success: true, data: payload })
    expect(mocks.createApply).toHaveBeenCalledWith()
  })

  it('服务里的校验错误以失败信封回给渲染层,不带堆栈', async () => {
    mocks.decide.mockRejectedValue(new Error('这条申请不存在,可能已被删除'))
    const result = (await handlerFor(IPC.IPC_LAB_APPLICATION_DECIDE)(
      {},
      { id: 'missing', decision: 'approved', confirmed: true },
    )) as { success: boolean; error?: string }
    expect(result.success).toBe(false)
    expect(result.error).toBe('这条申请不存在,可能已被删除')
  })

  it('申请变化经 lab:applications:changed 扇出到各端', () => {
    for (const listener of mocks.listeners) listener({ reason: 'submitted', id: 'apply-2' })
    expect(mocks.fanout).toHaveBeenCalledWith(IPC.IPC_LAB_APPLICATIONS_CHANGED, {
      reason: 'submitted',
      id: 'apply-2',
    })
  })
})
