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

const AUTH_ISSUE_KEYS: Record<string, [key: string, fallback: string]> = {
  'login-required': [
    'remote.auth.required',
    '这个中继需要登录：在这台电脑上登录一次即可，手机扫码不受影响。',
  ],
  'invalid-credentials': ['remote.auth.invalid', '中继账号或密码不正确，请重新登录。'],
  'login-locked': ['remote.auth.locked', '中继账号登录尝试次数过多，请稍后再试。'],
  'relay-unreachable': ['remote.auth.unreachable', '连不上中继的登录接口，请检查网络后重试。'],
}

/** 账号登录环节的提示(设置分区与手机图标弹层共用);没有问题时为 null。 */
export function remoteAuthIssueText(status: unknown, t: Translate): string | null {
  if (!status || typeof status !== 'object') return null
  const issue = (status as { authIssue?: unknown }).authIssue
  if (typeof issue !== 'string' || !Object.hasOwn(AUTH_ISSUE_KEYS, issue)) return null
  const [key, fallback] = AUTH_ISSUE_KEYS[issue]
  return t(key, fallback)
}

/**
 * 要给教师看的问题说明(设置分区与手机图标弹层共用);没有问题时为 null。
 *
 * Agent 还在、只是连不上中继:说「正在重连」。这一段原因是 Go 的原始报错
 * (如 failed to ping: …),教师看不懂也无从处理,只留在主进程日志里。
 * 出错状态才显示主进程给的说明:登录类的本来就是中文,Agent 崩溃详情留给排查。
 */
export function remoteProblemText(status: unknown, t: Translate): string | null {
  const authIssue = remoteAuthIssueText(status, t)
  if (authIssue !== null) return authIssue
  if (!status || typeof status !== 'object') return null
  const remote = status as { state?: unknown; connectionMode?: unknown; error?: unknown }
  if (remote.state === 'online' && remote.connectionMode === 'offline') {
    return t('remote.problem.reconnecting', '与中继的连接中断，正在自动重连…')
  }
  return remote.state === 'error' && typeof remote.error === 'string' ? remote.error : null
}

/**
 * 访问钥匙的使用情况(设置分区与手机图标弹层共用);没有钥匙时为 null。
 * 时间按本机时区固定写成「年-月-日 时:分」:不随界面语言变,也不受系统区域设置影响。
 */
export function remoteKeyUsageText(key: unknown, t: Translate): string | null {
  if (!key || typeof key !== 'object' || (key as { present?: unknown }).present !== true)
    return null
  const lastUsedAt = (key as { lastUsedAt?: unknown }).lastUsedAt
  const unused = t('remote.key.unused', '已生成，还没用过')
  if (typeof lastUsedAt !== 'number' || !Number.isFinite(lastUsedAt)) return unused
  const when = new Date(lastUsedAt)
  if (Number.isNaN(when.getTime())) return unused
  const pad = (part: number) => String(part).padStart(2, '0')
  const text = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`
  return t('remote.key.lastUsed', '已生成，最近使用 {when}').replace('{when}', text)
}
