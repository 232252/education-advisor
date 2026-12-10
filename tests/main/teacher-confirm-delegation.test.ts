// =============================================================
// 第 4 批(ADR 0023) — 教师确认的委托授权:「同意,这次剩下的也交给你」
//
// 契约: 教师在确认框上多按一次「也交给你」,主进程按「发起连接的身份号 + 会话号 + 确认类型」
// 登记(只在内存里);之后同一连接的同一对话里同类的确认不再弹。
// 两条硬线在主进程落实,不靠界面藏按钮:删除类、极致 AI 模式的费用确认,以及调用点标了
// 「每次都问」的(作废访问钥匙、已批过的任务改量规)——渲染层就算把「也交给你」回传上来
// 也一律忽略、不登记。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELEGABLE_CONFIRM_KINDS } from '../../src/shared/api/teacher-confirm'
import { runWithHostCallContext } from '../../src/main/ipc/handle'
import {
  listDelegations,
  requestTeacherConfirm,
  requireTeacherConfirm,
  resetTeacherConfirmForTests,
  resolveTeacherConfirm,
  revokeDelegations,
  setTeacherConfirmSender,
  type TeacherConfirmKind,
  type TeacherConfirmRequest,
} from '../../src/main/services/teacher-confirm'

type ConfirmInput = Parameters<typeof requestTeacherConfirm>[0]
type Where = { clientId?: string; sessionId?: string }

const here: Where = { clientId: 'c1', sessionId: 's1' }

/** 在指定的连接身份与会话里发起一次确认,记下推给窗口的请求 */
function ask(input: ConfirmInput, where: Where = here) {
  let request: TeacherConfirmRequest | undefined
  const push = vi.fn((req: TeacherConfirmRequest) => {
    request = req
  })
  setTeacherConfirmSender(push)
  const promise = runWithHostCallContext({ principal: 'teacher', ...where }, () =>
    requestTeacherConfirm(input),
  )
  return { promise, pushed: push, request: () => request as TeacherConfirmRequest | undefined }
}

/** 教师在第一处确认上点「同意,这次剩下的也交给你」 */
async function delegate(kind: TeacherConfirmKind, where: Where = here) {
  const first = ask({ kind, detail: '第一次' }, where)
  expect(resolveTeacherConfirm(first.request()?.id ?? '', true, true)).toBe(true)
  await expect(first.promise).resolves.toBe(true)
}

/** 弹了框、教师点取消,把这次确认收掉 */
async function decline(asked: ReturnType<typeof ask>) {
  expect(asked.pushed).toHaveBeenCalledTimes(1)
  resolveTeacherConfirm(asked.request()?.id ?? '', false)
  await expect(asked.promise).resolves.toBe(false)
}

beforeEach(() => {
  resetTeacherConfirmForTests()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  resetTeacherConfirmForTests()
  vi.restoreAllMocks()
})

describe('可委托的范围(两条硬线的第一道闸)', () => {
  it('只有实验室写入 / 设置写入 / 远程访问操作三类;删除类与极致模式的费用确认不在里面', () => {
    expect([...DELEGABLE_CONFIRM_KINDS]).toEqual(['lab-write', 'settings-write', 'remote-control'])
  })

  it('教师确认窗口不可用时照旧拒绝,不因为「已经委托过」放行', async () => {
    await delegate('lab-write')
    setTeacherConfirmSender(null)
    await expect(
      runWithHostCallContext({ principal: 'teacher', ...here }, () =>
        requestTeacherConfirm({ kind: 'lab-write' }),
      ),
    ).rejects.toThrow('教师确认窗口不可用')
  })
})

describe('没有委托时:照旧弹,请求上写明能不能委托', () => {
  it('三类可委托的:请求带 canDelegate=true,以及发起连接的身份号与会话号', async () => {
    const asked = ask({ kind: 'lab-write', detail: '写入试管' })
    expect(asked.request()).toMatchObject({
      kind: 'lab-write',
      detail: '写入试管',
      clientId: 'c1',
      sessionId: 's1',
      canDelegate: true,
    })
    resolveTeacherConfirm(asked.request()?.id ?? '', true)
    await expect(asked.promise).resolves.toBe(true)
  })

  it('删除考试 / 极致 AI 模式:canDelegate=false(界面上不该有第三个按钮)', async () => {
    for (const kind of ['delete-exam', 'extreme-grading'] as const) {
      const asked = ask({ kind })
      expect(asked.request(), kind).toMatchObject({ kind, canDelegate: false })
      resolveTeacherConfirm(asked.request()?.id ?? '', true)
      await expect(asked.promise).resolves.toBe(true)
    }
  })

  it('调用点标了「每次都问」:即使是可委托的类型,canDelegate 也是 false', async () => {
    const asked = ask({ kind: 'remote-control', detail: '作废访问钥匙', alwaysAsk: true })
    expect(asked.request()).toMatchObject({ kind: 'remote-control', canDelegate: false })
    await decline(asked)
  })
})

describe('点了「同意,这次剩下的也交给你」', () => {
  it('这一次算确认并登记:同一连接的同一对话里同类不再弹,直接放行', async () => {
    await delegate('lab-write')
    expect(listDelegations(here)).toEqual(['lab-write'])
    const again = ask({ kind: 'lab-write', detail: '第二次' })
    await expect(again.promise).resolves.toBe(true)
    expect(again.pushed).not.toHaveBeenCalled()
  })

  it('requireTeacherConfirm 同样不再停住(调用它的工具一路做完)', async () => {
    await delegate('settings-write')
    await expect(
      runWithHostCallContext({ principal: 'teacher', ...here }, () =>
        requireTeacherConfirm({ kind: 'settings-write', detail: '改一个开关' }),
      ),
    ).resolves.toBeUndefined()
  })

  it('换一个对话不跟着走', async () => {
    await delegate('lab-write')
    await decline(ask({ kind: 'lab-write' }, { clientId: 'c1', sessionId: 's2' }))
  })

  it('换一个连接不跟着走(别的设备打开同一个对话)', async () => {
    await delegate('lab-write')
    await decline(ask({ kind: 'lab-write' }, { clientId: 'c2', sessionId: 's1' }))
  })

  it('只管同一类:另外两类照旧各问一次', async () => {
    await delegate('lab-write')
    await decline(ask({ kind: 'settings-write' }))
    await decline(ask({ kind: 'remote-control' }))
  })
})

describe('两条硬线:回传了「也交给你」也不登记', () => {
  it('删除考试:不登记,下一次照样弹', async () => {
    await delegate('delete-exam')
    expect(listDelegations(here)).toEqual([])
    await decline(ask({ kind: 'delete-exam' }))
  })

  it('极致 AI 模式的费用确认:不登记,下一次照样弹', async () => {
    await delegate('extreme-grading')
    expect(listDelegations(here)).toEqual([])
    await decline(ask({ kind: 'extreme-grading' }))
  })

  it('调用点标了「每次都问」:同类已经委托过也照样弹,且不因此多出登记', async () => {
    await delegate('remote-control')
    const asked = ask({ kind: 'remote-control', detail: '作废访问钥匙', alwaysAsk: true })
    expect(asked.pushed).toHaveBeenCalledTimes(1)
    resolveTeacherConfirm(asked.request()?.id ?? '', true, true)
    await expect(asked.promise).resolves.toBe(true)
    expect(listDelegations(here)).toEqual(['remote-control'])
  })

  it('教师点的是取消:带着「也交给你」也不登记', async () => {
    const asked = ask({ kind: 'lab-write' })
    resolveTeacherConfirm(asked.request()?.id ?? '', false, true)
    await expect(asked.promise).resolves.toBe(false)
    expect(listDelegations(here)).toEqual([])
  })

  it('只点「同意」(没点也交给你):这一次放行,但不登记', async () => {
    const asked = ask({ kind: 'lab-write' })
    resolveTeacherConfirm(asked.request()?.id ?? '', true)
    await expect(asked.promise).resolves.toBe(true)
    expect(listDelegations(here)).toEqual([])
  })
})

describe('没有连接身份或会话号的运行:无从委托', () => {
  it('没有会话号的(定时任务、渠道消息):canDelegate=false,回传也不登记', async () => {
    const noSession = { clientId: 'c1' }
    const asked = ask({ kind: 'lab-write' }, noSession)
    expect(asked.request()).toMatchObject({ canDelegate: false })
    resolveTeacherConfirm(asked.request()?.id ?? '', true, true)
    await expect(asked.promise).resolves.toBe(true)
    expect(listDelegations(noSession)).toEqual([])
    await decline(ask({ kind: 'lab-write' }, noSession))
  })

  it('没有连接身份的调用:canDelegate=false,回传也不登记', async () => {
    const noClient = { sessionId: 's1' }
    const asked = ask({ kind: 'lab-write' }, noClient)
    expect(asked.request()).toMatchObject({ canDelegate: false })
    resolveTeacherConfirm(asked.request()?.id ?? '', true, true)
    await expect(asked.promise).resolves.toBe(true)
    expect(listDelegations(noClient)).toEqual([])
  })

  it('显式传了会话号的调用:登记跟着那个会话号走', async () => {
    const asked = ask({ kind: 'lab-write', sessionId: 's-explicit' })
    expect(asked.request()).toMatchObject({ sessionId: 's-explicit', canDelegate: true })
    resolveTeacherConfirm(asked.request()?.id ?? '', true, true)
    await expect(asked.promise).resolves.toBe(true)
    expect(listDelegations({ clientId: 'c1', sessionId: 's-explicit' })).toEqual(['lab-write'])
    expect(listDelegations(here)).toEqual([])
  })
})

describe('收回', () => {
  async function delegateAll() {
    await delegate('lab-write')
    await delegate('settings-write')
    await delegate('remote-control')
  }

  it('一键收回本对话的全部委托:之后又弹;别的对话的不受影响', async () => {
    await delegateAll()
    await delegate('lab-write', { clientId: 'c1', sessionId: 's2' })
    expect(revokeDelegations(here)).toBe(3)
    expect(listDelegations(here)).toEqual([])
    await decline(ask({ kind: 'lab-write' }))
    expect(listDelegations({ clientId: 'c1', sessionId: 's2' })).toEqual(['lab-write'])
  })

  it('只收回一类:另外两类还在', async () => {
    await delegateAll()
    expect(revokeDelegations(here, 'settings-write')).toBe(1)
    expect(listDelegations(here)).toEqual(['lab-write', 'remote-control'])
    await decline(ask({ kind: 'settings-write' }))
    await expect(ask({ kind: 'lab-write' }).promise).resolves.toBe(true)
  })

  it('没有连接身份时什么都收不回(别的设备不能替人收回)', async () => {
    await delegate('lab-write')
    expect(revokeDelegations({ sessionId: 's1' })).toBe(0)
    expect(listDelegations(here)).toEqual(['lab-write'])
  })

  it('重置后不残留——登记只在内存里,应用重启就清空', async () => {
    await delegateAll()
    resetTeacherConfirmForTests()
    expect(listDelegations(here)).toEqual([])
    await decline(ask({ kind: 'lab-write' }))
  })
})
