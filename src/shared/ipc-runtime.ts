// =============================================================
// IPC 运行时 — Electron preload 与浏览器 WebUI 共用调用入口
// invoke/on/send 在调用时解析 runtime,模块加载期不碰 electron
// =============================================================

export interface IpcInvokeOptions {
  /** 仅显式提供时允许 WebUI 在断线重连后重放;普通调用永不自动重放。 */
  idempotencyKey?: string
}

export interface IpcEventScope {
  sessionId?: string
  runId?: string
  taskId?: string
  agentId?: string
}

export interface IpcRuntime {
  // 对齐 ipcRenderer.invoke: 各域 API 自行收窄返回值。
  // 第二个参数可不传 options;传入时 WebUI 会把它从 RPC args 中剥离。
  // 保留 ...args 重载,182 个 preload 方法的调用形状与类型不变。
  // biome-ignore lint/suspicious/noExplicitAny: 见上
  invoke(channel: string, ...args: unknown[]): Promise<any>
  // biome-ignore lint/suspicious/noExplicitAny: 见上
  invoke(channel: string, options: IpcInvokeOptions, ...args: unknown[]): Promise<any>
  on(channel: string, listener: (data: unknown) => void, scope?: IpcEventScope): () => void
  send(channel: string, ...args: unknown[]): void
}

let runtime: IpcRuntime | null = null

export function setIpcRuntime(next: IpcRuntime): void {
  runtime = next
}

export function getIpcRuntime(): IpcRuntime {
  if (!runtime) {
    throw new Error('window.api is not available. Are you running inside Electron?')
  }
  return runtime
}

// biome-ignore lint/suspicious/noExplicitAny: 与 ipcRenderer.invoke 同形
export function ipcInvoke(channel: string, ...args: unknown[]): Promise<any> {
  return getIpcRuntime().invoke(channel, ...args)
}

export function ipcOn<T>(
  channel: string,
  callback: (data: T) => void,
  scope?: IpcEventScope,
): () => void {
  return getIpcRuntime().on(channel, callback as (data: unknown) => void, scope)
}

export function ipcSend(channel: string, ...args: unknown[]): void {
  getIpcRuntime().send(channel, ...args)
}
