// =============================================================
// 教师点击确认 — 对话工具在主进程里停下，等界面 ConfirmDialog
//
// confirm:true 是模型自己填的参数，不能当作教师已经点过确认。
// 高费用（极致 AI）、破坏性写入（删考试）和实验室写入走这里：把请求推到渲染进程，
// Promise 直到教师点确认或取消才结束。取消时调用方不得落库。
// =============================================================

import { randomUUID } from 'node:crypto'
import { DELEGABLE_CONFIRM_KINDS } from '@shared/api/teacher-confirm'
import { getCurrentHostCallContext } from '../ipc/handle'

export type TeacherConfirmKind =
  | 'extreme-grading'
  | 'delete-exam'
  | 'lab-write'
  | 'settings-write'
  | 'remote-control'
  /** 对话工具对批改任务做不能撤销的操作（删除任务、改量规使已批结果作废），ADR 0023 */
  | 'grading-write'

/** 可以委托给对话的三类（ADR 0023，清单在共享文件里，渲染层照同一份出按钮） */
export { DELEGABLE_CONFIRM_KINDS }

export type DelegableConfirmKind = (typeof DELEGABLE_CONFIRM_KINDS)[number]

function isDelegableConfirmKind(kind: TeacherConfirmKind): kind is DelegableConfirmKind {
  return (DELEGABLE_CONFIRM_KINDS as readonly TeacherConfirmKind[]).includes(kind)
}

export interface TeacherConfirmInput {
  kind: TeacherConfirmKind
  detail?: string
  sessionId?: string
  runId?: string
  /**
   * 这一次即使同类已经委托也要问:删除类的子操作(作废访问钥匙)、已批过的任务改量规。
   * 由主进程的调用点写死,不是模型能填的参数。
   */
  alwaysAsk?: boolean
}

export interface TeacherConfirmRequest {
  id: string
  kind: TeacherConfirmKind
  /** 任务名或考试名，展示用，不是文案 */
  detail?: string
  clientId?: string
  sessionId?: string
  runId?: string
  /** 这次确认能不能委托给对话(界面上有没有「这次剩下的也交给你」这个按钮) */
  canDelegate?: boolean
}

type Waiter = {
  resolve: (accepted: boolean) => void
  reject: (err: Error) => void
  /** 教师点「也交给你」时可以登记的委托;不可委托的类型、没有发起连接或会话号的是 null */
  delegation: { scope: DelegationScope; kind: DelegableConfirmKind } | null
}

const waiters = new Map<string, Waiter>()

/**
 * 委托登记:键是「发起连接的身份号 + 会话号 + 确认类型」,只在内存里(重启清空)。
 * 连接身份号由网关从连接上定(桌面主窗口一次运行共用一个号,手机上是浏览器 Cookie 里的号),
 * 不从请求参数取——别的设备即使打开同一个对话也用不上这份授权。
 */
export interface DelegationScope {
  clientId?: string
  sessionId?: string
}

const delegations = new Map<string, DelegableConfirmKind>()

function delegationKey(scope: DelegationScope, kind: TeacherConfirmKind): string | null {
  if (!scope.clientId || !scope.sessionId) return null
  return JSON.stringify([scope.clientId, scope.sessionId, kind])
}

/** 这次确认点「也交给你」时能登记的类型;不可委托、标了每次都问、没有发起连接或会话号的都是 null */
function delegableKindOf(
  input: TeacherConfirmInput,
  scope: DelegationScope,
): DelegableConfirmKind | null {
  if (input.alwaysAsk) return null
  if (!isDelegableConfirmKind(input.kind)) return null
  return scope.clientId && scope.sessionId ? input.kind : null
}

function hasDelegation(scope: DelegationScope, kind: DelegableConfirmKind): boolean {
  const key = delegationKey(scope, kind)
  return key !== null && delegations.has(key)
}

/** 这个连接的这个对话里已经委托出去的类型(按 DELEGABLE_CONFIRM_KINDS 的顺序) */
export function listDelegations(scope: DelegationScope): DelegableConfirmKind[] {
  return DELEGABLE_CONFIRM_KINDS.filter((kind) => hasDelegation(scope, kind))
}

/**
 * 收回委托:带类型只收那一类,不带就全部收回。返回收回了几条。
 * 没有连接身份或会话号时什么都收不回。
 */
export function revokeDelegations(scope: DelegationScope, kind?: TeacherConfirmKind): number {
  const targets = kind === undefined ? [...DELEGABLE_CONFIRM_KINDS] : [kind]
  let revoked = 0
  for (const target of targets) {
    const key = delegationKey(scope, target)
    if (key !== null && delegations.delete(key)) revoked += 1
  }
  return revoked
}

/** 超时兜底: 窗口销毁/教师不回传时不永久挂起(删考试/极致 AI 工具卡死) */
const CONFIRM_TIMEOUT_MS = 5 * 60 * 1000

export type TeacherConfirmSender = (req: TeacherConfirmRequest) => void

let sender: TeacherConfirmSender | null = null

export function setTeacherConfirmSender(next: TeacherConfirmSender | null): void {
  sender = next
}

/**
 * 渲染进程回传。未知 id 返回 false，不抛。
 * delegate=true 是教师同时点了「同意，这次剩下的也交给你」:只有这次确认本来就能委托时才登记。
 */
export function resolveTeacherConfirm(id: string, accepted: boolean, delegate = false): boolean {
  const waiter = waiters.get(id)
  if (!waiter) return false
  waiters.delete(id)
  if (accepted && delegate && waiter.delegation) {
    const key = delegationKey(waiter.delegation.scope, waiter.delegation.kind)
    if (key !== null) delegations.set(key, waiter.delegation.kind)
  }
  waiter.resolve(accepted)
  return true
}

export function resetTeacherConfirmForTests(): void {
  for (const waiter of waiters.values()) {
    waiter.reject(new Error('教师确认已重置'))
  }
  waiters.clear()
  delegations.clear()
  sender = null
}

function cancelledMessage(kind: TeacherConfirmKind): string {
  if (kind === 'extreme-grading') return '教师取消了极致 AI 模式，未创建或更改任务'
  if (kind === 'lab-write') return '教师取消了实验室写入，实验室台账未更改'
  if (kind === 'settings-write') return '教师取消了修改设置，设置未更改'
  if (kind === 'remote-control') return '教师取消了远程访问操作，没有做任何更改'
  if (kind === 'grading-write') return '教师取消了这项批改作业操作，没有做任何更改'
  return '教师取消了删除考试，未删除'
}

/**
 * 弹出确认并等待教师点击。true=确认，false=取消。
 * 同一连接的同一对话里已经把这一类交给 AI 了,就不再弹、直接算确认(删除类与极致模式的费用确认永远不会走到这)。
 * 没有窗口、或本轮已被中止时抛错，调用方不得继续写入。
 */
export async function requestTeacherConfirm(
  input: TeacherConfirmInput,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!sender) {
    throw new Error('教师确认窗口不可用，操作已取消')
  }
  if (signal?.aborted) {
    throw new Error('教师确认已中断，操作已取消')
  }
  const context = getCurrentHostCallContext()
  const scope: DelegationScope = {
    clientId: context?.clientId,
    sessionId: input.sessionId ?? context?.sessionId,
  }
  const delegableKind = delegableKindOf(input, scope)
  if (delegableKind && hasDelegation(scope, delegableKind)) {
    console.log(
      `[TeacherConfirm] ${delegableKind} 本次对话已交给 AI，不再逐次确认${input.detail ? `：${input.detail}` : ''}`,
    )
    return true
  }
  const req: TeacherConfirmRequest = {
    id: randomUUID(),
    kind: input.kind,
    detail: input.detail,
    clientId: scope.clientId,
    sessionId: scope.sessionId,
    runId: input.runId ?? context?.runId,
    canDelegate: delegableKind !== null,
  }
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = () => {
      waiters.delete(req.id)
      finish(() => reject(new Error('教师确认已中断，操作已取消')))
    }
    waiters.set(req.id, {
      resolve: (accepted) => finish(() => resolve(accepted)),
      reject: (err) => finish(() => reject(err)),
      delegation: delegableKind ? { scope: { ...scope }, kind: delegableKind } : null,
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    // 防呆: 渲染端窗口销毁/不回传时 waiter 永久挂起且 Map 泄漏。
    // 超时自动按取消处理,调用方不得继续写入。
    timer = setTimeout(() => {
      waiters.delete(req.id)
      finish(() => reject(new Error('教师确认超时未响应，操作已取消')))
    }, CONFIRM_TIMEOUT_MS)
    try {
      sender?.(req)
    } catch (err) {
      waiters.delete(req.id)
      finish(() => reject(err instanceof Error ? err : new Error(String(err))))
    }
  })
}

/** 教师点取消时抛错，调用方必须放在任何写入之前。 */
export async function requireTeacherConfirm(
  input: TeacherConfirmInput,
  signal?: AbortSignal,
): Promise<void> {
  const accepted = await requestTeacherConfirm(input, signal)
  if (!accepted) throw new Error(cancelledMessage(input.kind))
}
