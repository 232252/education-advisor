// =============================================================
// remote-status-text — 远程访问状态 / 连接方式的文案
// 远程访问分区与手机图标弹层共用。状态值来自主进程(也可能是旧版本),
// 不认识的值一律显示「—」,不把原始英文键漏到界面上。
// =============================================================

import type { RemoteAccessStatus } from '@shared/remote-protocol'

type Translate = (key: string, fallback: string) => string

const STATE_KEYS: Record<string, string> = {
  disabled: 'remote.state.disabled',
  starting: 'remote.state.starting',
  online: 'remote.state.online',
  pairing: 'remote.state.pairing',
  controlled: 'remote.state.controlled',
  error: 'remote.state.error',
}

const MODE_KEYS: Record<string, string> = {
  p2p: 'remote.mode.p2p',
  turn: 'remote.mode.turn',
  relay: 'remote.mode.relay',
  offline: 'remote.mode.offline',
}

function lookup(table: Record<string, string>, value: unknown, t: Translate): string {
  const key = typeof value === 'string' && Object.hasOwn(table, value) ? table[value] : undefined
  return key ? t(key, key) : '—'
}

export function remoteStateText(status: unknown, t: Translate): string {
  if (!status || typeof status !== 'object') return '—'
  return lookup(STATE_KEYS, (status as { state?: unknown }).state, t)
}

export function remoteModeText(mode: unknown, t: Translate): string {
  return lookup(MODE_KEYS, mode, t)
}

/** Agent 在跑的三种状态:在线待配对 / 等待扫码 / 正在被控制。 */
export type OnlineRemoteStatus = RemoteAccessStatus & {
  state: 'online' | 'pairing' | 'controlled'
}

export function isRemoteOnline(status: unknown): status is OnlineRemoteStatus {
  if (!status || typeof status !== 'object') return false
  const state = (status as { state?: unknown }).state
  return state === 'online' || state === 'pairing' || state === 'controlled'
}
