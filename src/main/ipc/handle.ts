// =============================================================
// ipc/handle — ipcMain.handle 注册包装
//
// 统一百余个 handler 的「调服务 → 失败打日志 → 返回失败信封」骨架:
//   - 日志格式与旧手写 catch 逐字一致: `[IPC] <标签>: <msg>`
//     标签默认 `${channel} failed`(通道值即日志标签,如 'skill:list');
//     日志含参数插值的 handler(如 `cron:update failed for "${id}"`)
//     传 opts.label 从参数构造,文案逐字保留
//   - 默认失败信封 { success:false, error: msg };数组/单值/复合返回域
//     经 opts.onError 定制
//   - opts.timer 接入 startIpcTimer 计时(原 try/finally stop 样板收口)
//   - fn 首参是 IpcMainInvokeEvent(与原生 handle 一致),不用可写 _e
//   - 兼容一期位置参数写法 handleIpc(ch, fn, onErrorFn)
//   - 同时写入 IpcRegistry,供本机 HTTPS WebUI 走同一套 handler
// =============================================================

import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import { startIpcTimer } from '@shared/debug'
import type { IpcMainInvokeEvent } from 'electron'
import { ipcMain } from 'electron'
import {
  type RegisteredInvokeHandler,
  registerInvokeHandler,
  registerSendHandler as registerRpcSendHandler,
} from '../rpc/registry'
import { resolveAppDataDir } from '../services/paths'
import { errText } from '../utils/err-text'
import { canAccessChannel, type WebUiPrincipal, type WebUiSurface } from './access-policy'

export { dispatchSendHandler, hasInvokeHandler, invokeRegisteredHandler } from '../rpc/registry'

type InvokeHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>
type SendHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => void

const legacyIpcEnabled = process.env.VITEST === 'true'
const hostCallContext = new AsyncLocalStorage<WebUiInvokeContext>()

export function getCurrentHostCallContext(): WebUiInvokeContext | undefined {
  return hostCallContext.getStore()
}

export function updateCurrentHostCallContext(patch: Partial<WebUiInvokeContext>): void {
  const context = hostCallContext.getStore()
  if (context) Object.assign(context, patch)
}

/** 在一份指定的宿主调用上下文里执行（测试用：不经网关也能带着连接身份与会话号调服务）。 */
export function runWithHostCallContext<T>(context: WebUiInvokeContext, fn: () => T): T {
  return hostCallContext.run(context, fn)
}

export function registerSendHandler(channel: string, fn: SendHandler): void {
  registerRpcSendHandler(channel, fn as unknown as (event: unknown, ...args: unknown[]) => void)
  if (legacyIpcEnabled) {
    ipcMain.on(channel, (event, ...args: unknown[]) => {
      try {
        fn(event as IpcMainInvokeEvent, ...args)
      } catch (err) {
        console.error(`[IPC] ${channel} (send) failed:`, errText(err))
      }
    })
  }
}

export function handleIpc<A extends unknown[]>(
  channel: string,
  fn: (event: IpcMainInvokeEvent, ...args: A) => unknown,
  opts?:
    | ((msg: string) => unknown)
    | {
        /** 失败返回值(默认 { success:false, error: msg }) */
        onError?: (msg: string) => unknown
        /**
         * 失败日志标签主体(不含 '[IPC] ' 前缀与结尾冒号),按 handler 参数插值,
         * 如 (id) => `cron:update failed for "${id}"`。参数用 any[] 以免参与
         * A 的泛型推断(推断冲突会把 A 错误收窄到 label 的参数个数)。
         */
        // biome-ignore lint/suspicious/noExplicitAny: 见上 — any[] 刻意阻断 label 参数参与 A 的推断
        label?: (...args: any[]) => string
        /** startIpcTimer 计时标签: 调用全程计时,finally 中 stop(原 try/finally 样板收口) */
        timer?: string
      },
): void {
  const wrapped: InvokeHandler = async (event, ...args) => {
    const stop = startIpcTimer(
      opts && typeof opts !== 'function' && opts.timer ? opts.timer : channel,
    )
    try {
      const context = event as unknown as {
        webUi?: boolean
        principal?: WebUiPrincipal
        surface?: WebUiSurface
        clientId?: string
        sessionId?: string
        runId?: string
        taskId?: string
        agentId?: string
        uploadsDir?: string
        loopback?: boolean
      }
      const invoke = () => fn(event, ...(args as A))
      return await (context.webUi
        ? hostCallContext.run(
            {
              principal: context.principal ?? 'teacher',
              surface: context.surface ?? 'remote-web',
              clientId: context.clientId,
              sessionId: context.sessionId,
              runId: context.runId,
              taskId: context.taskId,
              agentId: context.agentId,
              uploadsDir: context.uploadsDir,
              loopback: context.loopback,
            },
            invoke,
          )
        : invoke())
    } catch (err: unknown) {
      const msg = errText(err)
      const onError = typeof opts === 'function' ? opts : opts?.onError
      const tag =
        opts && typeof opts !== 'function' && opts.label ? opts.label(...args) : `${channel} failed`
      console.error(`[IPC] ${tag}:`, msg)
      return onError ? onError(msg) : { success: false, error: msg }
    } finally {
      stop?.()
    }
  }
  registerInvokeHandler(channel, wrapped as unknown as RegisteredInvokeHandler)
  if (legacyIpcEnabled) ipcMain.handle(channel, wrapped)
}

export interface WebUiInvokeContext {
  /** 连接创建时绑定，handler / 后续宿主内部调用不得从请求参数提权。 */
  principal: WebUiPrincipal
  /** 请求来源表面；远程管理端不能借 admin 语义调用原生设备。 */
  surface?: WebUiSurface
  /** 网关分配的稳定连接 ID，用于确认/提问归属，不是访问令牌。 */
  clientId?: string
  sessionId?: string
  runId?: string
  taskId?: string
  agentId?: string
  /** 当前 Host 装配的上传根；内部 Host 与远程 WebUI 必须隔离。 */
  uploadsDir?: string
  /** 仅网关从实际 socket 来源推导；缺少此字段时一律按非 loopback 处理。 */
  loopback?: boolean
}

/** WebUI 调用进度推送用的假 IpcMainInvokeEvent(sender.send → 该 WS 连接) */
export function createWebInvokeEvent(
  send: (channel: string, payload: unknown) => void,
  context: WebUiInvokeContext = { principal: 'teacher' },
): IpcMainInvokeEvent {
  return {
    webUi: true,
    principal: context.principal,
    surface: context.surface ?? 'remote-web',
    clientId: context.clientId,
    sessionId: context.sessionId,
    runId: context.runId,
    taskId: context.taskId,
    agentId: context.agentId,
    uploadsDir: context.uploadsDir,
    loopback: context.loopback,
    sender: {
      isDestroyed: () => false,
      send: (channel: string, ...payload: unknown[]) => {
        // 业务 handler 内直接 sender.send 也要过策略，不能绕过网关的事件过滤。
        if (!canAccessChannel(context.principal, channel, context.surface ?? 'remote-web').allowed)
          return
        send(channel, payload.length <= 1 ? payload[0] : payload)
      },
    },
  } as unknown as IpcMainInvokeEvent
}

export function getWebUploadsDir(event: unknown): string {
  const value = (event as { uploadsDir?: unknown } | null)?.uploadsDir
  return typeof value === 'string' && value
    ? value
    : path.join(resolveAppDataDir(), 'webui-uploads')
}

/** WebUI 假事件 — 不能弹主机文件对话框,否则在跑应用的电脑上选文件 */
export function isWebUiInvokeEvent(event: unknown): boolean {
  return Boolean(event && typeof event === 'object' && (event as { webUi?: boolean }).webUi)
}

/** 远程 WebUI 禁止原生能力；内部 host/desktop-shell 仍可走明确 allowlist。 */
export function isWebUiNativeDeniedEvent(event: unknown): boolean {
  if (!isWebUiInvokeEvent(event)) return false
  const context = event as { principal?: WebUiPrincipal; surface?: WebUiSurface }
  const principal = context.principal ?? 'teacher'
  const surface = context.surface ?? (principal === 'admin' ? 'internal-host' : 'remote-web')
  return surface === 'remote-web' || (principal !== 'host' && principal !== 'admin')
}

/**
 * 本地 Web 管理端可执行的明确 Host 动作白名单入口。
 * loopback 必须由网关从实际 socket 推导；请求参数不可设置，缺失时默认拒绝。
 * 不放开其他原生能力：restart / webui-status / webui-open / webui-regen-token。
 */
export function isLoopbackWebAdminEvent(event: unknown): boolean {
  if (!isWebUiInvokeEvent(event)) return false
  const context = event as {
    principal?: WebUiPrincipal
    surface?: WebUiSurface
    loopback?: unknown
  }
  return (
    context.loopback === true &&
    context.principal === 'web-admin' &&
    context.surface === 'remote-web'
  )
}
