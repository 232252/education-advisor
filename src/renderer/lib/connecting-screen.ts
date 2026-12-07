// =============================================================
// 连接失败页 — 桥没装上时 (连不上电脑、会话没了) 给人看的一屏
// 这时候没有 window.api, 渲染不了 React 应用, 用原生 DOM 拼。
// 以前只有两句话, 唯一的出路是手动刷新; 现在给「重试」, 远程访问的页面再给「重新连接」。
// =============================================================

import { t } from '../i18n'

export interface ConnectingScreenOptions {
  message: string
  hint?: string
  /** 给出即显示「重新连接」:远程访问的页面跳到中继的恢复页 */
  onResume?: () => void
}

const BASE_BUTTON_STYLE =
  'min-height:48px;padding:0 1.5rem;border-radius:0.75rem;font:inherit;font-size:1rem;font-weight:600;cursor:pointer'

function button(label: string, primary: boolean, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button')
  el.type = 'button'
  el.textContent = label
  el.dataset.action = primary ? 'primary' : 'secondary'
  el.setAttribute(
    'style',
    `${BASE_BUTTON_STYLE};border:1px solid ${
      primary ? '#2563eb' : '#d1d5db'
    };background:${primary ? '#2563eb' : '#ffffff'};color:${primary ? '#ffffff' : '#374151'}`,
  )
  el.addEventListener('click', onClick)
  return el
}

/**
 * 拼出连接失败页。两个按钮至少 48px 高:这一屏多半是在手机上看到的。
 * onRetry 必传 (启动入口默认给整页刷新), 便于测试。
 */
export function buildConnectingScreen({
  message,
  hint,
  onResume,
  onRetry,
}: ConnectingScreenOptions & { onRetry: () => void }): HTMLElement {
  const wrap = document.createElement('div')
  wrap.setAttribute(
    'style',
    'box-sizing:border-box;min-height:100%;margin:0 auto;max-width:36rem;padding:14vh 1.25rem 2rem;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.6;color:#111827',
  )

  const title = document.createElement('h1')
  title.textContent = 'Education Advisor WebUI'
  title.setAttribute('style', 'margin:0 0 .75rem;font-size:1.25rem')
  const messageEl = document.createElement('p')
  messageEl.setAttribute('style', 'margin:0 0 .5rem')
  messageEl.textContent = message
  wrap.append(title, messageEl)

  if (hint) {
    const hintEl = document.createElement('p')
    hintEl.setAttribute('style', 'margin:0 0 1.5rem;color:#666;font-size:.9rem')
    hintEl.textContent = hint
    wrap.append(hintEl)
  }

  const actions = document.createElement('div')
  actions.setAttribute('style', 'display:flex;flex-wrap:wrap;gap:.75rem')
  actions.append(button(t('common.retry', '重试'), true, onRetry))
  if (onResume) {
    actions.append(button(t('connect.reconnect', '重新连接'), false, onResume))
  }
  wrap.append(actions)
  return wrap
}

/** 把连接失败页画到 #root。「重试」默认整页刷新。 */
export function renderConnectingScreen(
  options: ConnectingScreenOptions,
  onRetry: () => void = () => window.location.reload(),
): void {
  const rootEl = document.getElementById('root')
  if (!rootEl) throw new Error('Root element #root not found')
  rootEl.replaceChildren(buildConnectingScreen({ ...options, onRetry }))
}
