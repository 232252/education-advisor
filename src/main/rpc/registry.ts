// Transport-independent Host RPC registry. No Electron imports.

export type RegisteredInvokeHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>
export type RegisteredSendHandler = (event: unknown, ...args: unknown[]) => void

const invokeHandlers = new Map<string, RegisteredInvokeHandler>()
const sendHandlers = new Map<string, RegisteredSendHandler>()

export function hasInvokeHandler(channel: string): boolean {
  return invokeHandlers.has(channel)
}

export function registerInvokeHandler(channel: string, handler: RegisteredInvokeHandler): void {
  invokeHandlers.set(channel, handler)
}

export function registerSendHandler(channel: string, handler: RegisteredSendHandler): void {
  sendHandlers.set(channel, handler)
}

export async function invokeRegisteredHandler(
  channel: string,
  event: unknown,
  args: unknown[],
): Promise<unknown> {
  const handler = invokeHandlers.get(channel)
  if (!handler) throw new Error(`Unknown RPC channel: ${channel}`)
  return handler(event, ...args)
}

export function dispatchSendHandler(channel: string, event: unknown, args: unknown[]): boolean {
  const handler = sendHandlers.get(channel)
  if (!handler) return false
  try {
    handler(event, ...args)
  } catch (err) {
    console.error(`[RPC] ${channel} (send) failed:`, err)
  }
  return true
}
