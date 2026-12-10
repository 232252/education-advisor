// =============================================================
// 第 4 批(ADR 0023) — 教师确认 IPC:回传带上「也交给你」,列出与收回本对话的委托
//
// 渲染层只传会话号;发起连接的身份号由主进程从宿主调用上下文里取,不从参数取——
// 别的设备拿同一个会话号列不出、也收不回人家对话里的委托。
// =============================================================

import * as IPC from '@shared/ipc-channels'
import type { TeacherConfirmKind, TeacherConfirmRequest } from '@shared/api/teacher-confirm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addWebUiFanoutListener } from '../../src/main/ipc/broadcast'
import { runWithHostCallContext } from '../../src/main/ipc/handle'
import { registerTeacherConfirmHandlers } from '../../src/main/ipc/teacher-confirm-handlers'
import { invokeRegisteredHandler } from '../../src/main/rpc/registry'
import {
  requestTeacherConfirm,
  resetTeacherConfirmForTests,
} from '../../src/main/services/teacher-confirm'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: class {},
}))

const win = { isDestroyed: () => false }

async function call(channel: string, event: unknown, ...args: unknown[]) {
  return (await invokeRegisteredHandler(channel, event, args)) as Record<string, unknown>
}

/** 经网关来的调用:连接身份号在事件上 */
const webEvent = (clientId: string) => ({ webUi: true, principal: 'host', clientId })

const listAs = (clientId: string, sessionId: unknown) =>
  call(IPC.IPC_TEACHER_CONFIRM_LIST_DELEGATIONS, webEvent(clientId), sessionId)

/** 从 clientId 的连接、在会话 sessionId 里发起一次确认,拿到推给界面的请求 */
async function askWithin(kind: TeacherConfirmKind, clientId = 'c1', sessionId = 's1') {
  const got: TeacherConfirmRequest[] = []
  const stop = addWebUiFanoutListener((channel, payload) => {
    if (channel === IPC.IPC_TEACHER_CONFIRM_REQUEST) got.push(payload as TeacherConfirmRequest)
  })
  const promise = runWithHostCallContext({ principal: 'host', clientId, sessionId }, () =>
    requestTeacherConfirm({ kind }),
  )
  await vi.waitFor(() => expect(got).toHaveLength(1))
  stop()
  return { promise, request: got[0] }
}

beforeEach(() => {
  resetTeacherConfirmForTests()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  registerTeacherConfirmHandlers(win as never)
})
afterEach(() => {
  resetTeacherConfirmForTests()
  vi.restoreAllMocks()
})

describe('respond — 回传带上「这次剩下的也交给你」', () => {
  it('教师同时点了「也交给你」:这一次放行,并登记发起连接这个对话的这一类', async () => {
    const { promise, request } = await askWithin('lab-write')
    expect(await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent('c1'), request.id, true, true)).toEqual({
      success: true,
      data: true,
    })
    await expect(promise).resolves.toBe(true)
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: ['lab-write'] })
  })

  it('只点同意(不带第三个参数):放行,不登记', async () => {
    const { promise, request } = await askWithin('lab-write')
    await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent('c1'), request.id, true)
    await expect(promise).resolves.toBe(true)
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: [] })
  })

  it('第三个参数不是 true(界面传错):当没点,不登记', async () => {
    for (const wrong of ['yes', 1, {}]) {
      const { promise, request } = await askWithin('lab-write')
      await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent('c1'), request.id, true, wrong)
      await expect(promise).resolves.toBe(true)
    }
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: [] })
  })

  it('教师点的是取消:即使带了「也交给你」也是取消,不登记', async () => {
    const { promise, request } = await askWithin('lab-write')
    expect(await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent('c1'), request.id, false, true)).toEqual({
      success: true,
      data: true,
    })
    await expect(promise).resolves.toBe(false)
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: [] })
  })

  it('id 不是非空字符串 → 失败信封;未知的 id → data=false', async () => {
    expect(await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent('c1'), '', true, true)).toEqual({
      success: false,
      error: 'missing confirm id',
    })
    expect(await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent('c1'), 'no-such-id', true, true)).toEqual({
      success: true,
      data: false,
    })
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: [] })
  })
})

describe('list / revoke — 只认发起连接自己的委托', () => {
  async function delegate(kind: TeacherConfirmKind, clientId = 'c1', sessionId = 's1') {
    const { promise, request } = await askWithin(kind, clientId, sessionId)
    await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent(clientId), request.id, true, true)
    await promise
  }

  it('别的连接拿同一个会话号来列:列出来是空的', async () => {
    await delegate('lab-write')
    expect(await listAs('c2', 's1')).toEqual({ success: true, kinds: [] })
    expect(await listAs('c1', 's2')).toEqual({ success: true, kinds: [] })
  })

  it('不带类型全部收回;带类型只收一类;返回收回了几条', async () => {
    await delegate('lab-write')
    await delegate('settings-write')
    await delegate('remote-control')
    expect(
      await call(IPC.IPC_TEACHER_CONFIRM_REVOKE, webEvent('c1'), 's1', 'settings-write'),
    ).toEqual({ success: true, data: 1 })
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: ['lab-write', 'remote-control'] })
    expect(await call(IPC.IPC_TEACHER_CONFIRM_REVOKE, webEvent('c1'), 's1')).toEqual({
      success: true,
      data: 2,
    })
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: [] })
  })

  it('别的连接拿同一个会话号来收:收不到', async () => {
    await delegate('lab-write')
    expect(await call(IPC.IPC_TEACHER_CONFIRM_REVOKE, webEvent('c2'), 's1')).toEqual({
      success: true,
      data: 0,
    })
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: ['lab-write'] })
  })

  it('收回之后同一类又开始弹', async () => {
    await delegate('lab-write')
    await call(IPC.IPC_TEACHER_CONFIRM_REVOKE, webEvent('c1'), 's1', 'lab-write')
    const { request } = await askWithin('lab-write')
    expect(request.kind).toBe('lab-write')
    await call(IPC.IPC_TEACHER_CONFIRM_RESPOND, webEvent('c1'), request.id, false)
  })

  it('会话号不是非空字符串 → 失败信封,不动登记', async () => {
    await delegate('lab-write')
    for (const bad of [undefined, '', 7, {}]) {
      expect(await call(IPC.IPC_TEACHER_CONFIRM_LIST_DELEGATIONS, webEvent('c1'), bad)).toEqual({
        success: false,
        error: 'sessionId required',
        kinds: [],
      })
      expect(await call(IPC.IPC_TEACHER_CONFIRM_REVOKE, webEvent('c1'), bad)).toEqual({
        success: false,
        error: 'sessionId required',
      })
    }
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: ['lab-write'] })
  })

  it('没有连接身份的调用:列出来是空的、收回 0 条,已登记的不受影响', async () => {
    await delegate('lab-write')
    expect(await call(IPC.IPC_TEACHER_CONFIRM_LIST_DELEGATIONS, {}, 's1')).toEqual({
      success: true,
      kinds: [],
    })
    expect(await call(IPC.IPC_TEACHER_CONFIRM_REVOKE, {}, 's1')).toEqual({ success: true, data: 0 })
    expect(await listAs('c1', 's1')).toEqual({ success: true, kinds: ['lab-write'] })
  })
})
