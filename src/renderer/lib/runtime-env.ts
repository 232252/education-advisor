// =============================================================
// 渲染端运行时 — Electron 桌面 vs 浏览器 WebUI
//
// 不能用 location.protocol 判断: Vite 开发态桌面窗口也是 http://localhost。
// 仅在 installWebBridge 连上网关后打标。
// =============================================================

let webUi = false
let capabilities = new Set<string>()
let generation = 0

export function setHostGeneration(value: number): void {
  generation = value
}

export function getHostGeneration(): number {
  return generation
}

export function setWebUiRuntime(on: boolean): void {
  webUi = on
}

export function isWebUiRuntime(): boolean {
  return webUi
}

export function setWebUiCapabilities(next: string[]): void {
  capabilities = new Set(next)
}

export function hasWebUiCapability(capability: string): boolean {
  return capabilities.has(capability)
}

export function getWebUiClientId(): string {
  try {
    const existing = sessionStorage.getItem('ea-webui-client-id')
    if (existing) return existing
    const created =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `web-${Date.now()}-${Math.random().toString(36).slice(2)}`
    sessionStorage.setItem('ea-webui-client-id', created)
    return created
  } catch {
    return `web-${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export function readWebUiToken(): string {
  try {
    return sessionStorage.getItem('ea-webui-k') || ''
  } catch {
    return ''
  }
}
