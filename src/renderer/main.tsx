// =============================================================
// React 渲染进程入口
// =============================================================

import React from 'react'
import ReactDOM from 'react-dom/client'
import { createWindowApi } from '../main/preload/api/create-window-api'
import { App } from './App'
import { initHtmlLang, startHealWatcher } from './i18n'
import { setWebApiOverride } from './lib/ipc-client'
import { withRemoteAccessApi } from './lib/remote-api'
import { installWebBridge } from './lib/web-bridge'
import type { WindowAPI } from './lib/window-api'
// Inter Variable(西文/数字主字体) — 必须在 globals.css 之前加载，
// 使 --font-sans 首位的 "Inter Variable" @font-face 就绪；CJK 仍走系统字体。
// 仅 latin/latin-ext 两子集(本地声明,见 styles/fonts.css 头注释)
import './styles/fonts.css'
// JetBrains Mono(等宽字体) — 用于代码块/数字表格/终端输出，跨平台一致；
// 400/500/700 三 weight 仅 latin 子集(此前整包 css 实为全 6 子集)
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/jetbrains-mono/latin-700.css'
// 霞鹜文楷 Light(阅卷红笔手写体,批注/✓/✗/得分) — 97 个 unicode-range 分片
// 按需加载。必须走 JS import 而不是 fonts.css 里的 @import：Vite 对 @import
// 内联进来的 css 不重写 url()，打包产物曾整体 404、静默回退楷体
// （JS import 的 css 会被 vite 当独立模块正确 rebase 并哈希发射，与
// jetbrains-mono 同路径）。子集声明见包内 lxgwwenkai-light.css。
import 'lxgw-wenkai-webfont/lxgwwenkai-light.css'
import './styles/globals.css'

initHtmlLang()
startHealWatcher()

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return entities[char]
  })
}

function renderConnecting(
  message: string,
  hint = '请从桌面应用设置或托盘菜单打开带访问令牌的地址。',
): void {
  const rootEl = document.getElementById('root')
  if (!rootEl) throw new Error('Root element #root not found')
  rootEl.innerHTML = `<div style="font-family:system-ui,sans-serif;max-width:36rem;margin:20vh auto;padding:1.5rem;line-height:1.6">
    <h1 style="font-size:1.25rem;margin:0 0 .75rem">Education Advisor WebUI</h1>
    <p>${escapeHtml(message)}</p>
    <p style="color:#666;font-size:.9rem">${escapeHtml(hint)}</p>
  </div>`
}

function renderApp(): void {
  const rootEl = document.getElementById('root')
  if (!rootEl) throw new Error('Root element #root not found')
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

async function boot(): Promise<void> {
  let remoteError: string | null = null
  const onRemoteTransport = (event: Event): void => {
    const detail = (event as CustomEvent<{ mode?: string; error?: string }>).detail
    if (detail?.mode === 'offline' && detail.error) remoteError = detail.error
  }
  window.addEventListener('ea:remote-transport', onRemoteTransport)
  const ok = await installWebBridge()
  window.removeEventListener('ea:remote-transport', onRemoteTransport)
  if (ok) {
    const api = withRemoteAccessApi(createWindowApi() as WindowAPI)
    setWebApiOverride(api)
    renderApp()
    return
  }
  if (remoteError) {
    renderConnecting(remoteError, '请在运行应用的电脑上检查远程访问设置，然后刷新页面或重新扫码。')
    return
  }
  renderConnecting(
    window.location.protocol !== 'https:' && window.location.protocol !== 'http:'
      ? '请使用桌面应用给出的访问地址。'
      : '无法连上本机 WebUI。请先确认桌面应用正在运行，且 WebUI 已设为「长期开启」或处在定时时段；然后用桌面应用设置里带访问令牌的地址重新打开（换过令牌或清过浏览器数据后需要重新扫码）。',
  )
}

void boot()
