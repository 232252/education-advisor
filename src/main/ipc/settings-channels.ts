// =============================================================
// settings-channels — 设置处理器里的渠道部分:凭据与重连的一张表
//
// batch266:此前 settings-handlers.ts 里是五份几乎相同的 reconnect 闭包、四份相同的「密钥进 keystore」
// 分支、get 里五段占位符、reset 里按名字点名的清理清单。微信与 QQ 加进来时没人回来补那份清单,
// 凭据永远删不掉(batch265 才补上)。这里把「哪个渠道、凭据放在 keystore 的哪个键、设置里的哪个字段、
// 身份字段是哪些、凭据齐全怎么判」收成一张表:写入口(set)、读占位符(get)、清理口(reset)都读它 ——
// 新增一个受管渠道只改 MANAGED_CHANNELS 这一处。
// =============================================================

import type { UnifiedSettings } from '@shared/types'
import { feishuBotService } from '../services/channels/adapters/feishu/connection'
import { channelManager } from '../services/channels/manager'
import { keystoreService } from '../services/keystore-service'
import { settingsService } from '../services/settings-service'
import { log } from '../utils/logger'

/** keystore 回显占位符: secret 永不离开本机,界面只显示"已加密保存" */
export const SECRET_PLACEHOLDER = '__keystore__'

export interface ManagedChannel {
  /** 渠道 id(= settings.channels.<id> 的键) */
  id: string
  /** 凭据在 keystore 里的键 */
  secretKey: string
  /** 设置里的密文字段:明文永远不进 settings.json(恒为空串 / 占位符) */
  secretPath: string
  /** 身份字段(应用 ID / 机器人 ID / 接口地址):粘贴时容易带进空白,保存前去首尾空白 */
  identityPaths: readonly string[]
  /** 除凭据之外,改了就要重连的设置路径(飞书的 appId 两条路径由镜像逻辑那一处重连,不列在这里) */
  reconnectPaths: readonly string[]
  /** 开关与凭据之外还得填齐的(没填齐不连) */
  hasIdentity: (s: UnifiedSettings) => boolean
}

const feishu: ManagedChannel = {
  id: 'feishu',
  secretKey: 'feishu-app-secret',
  secretPath: 'channels.feishu.appSecret',
  identityPaths: ['feishu.appId', 'channels.feishu.appId'],
  reconnectPaths: [
    'channels.feishu.enabled',
    'channels.feishu.allowGroups',
    'channels.feishu.agentId',
  ],
  hasIdentity: (s) => Boolean(s.channels.feishu.appId),
}
const dingtalk: ManagedChannel = {
  id: 'dingtalk',
  secretKey: 'dingtalk-client-secret',
  secretPath: 'channels.dingtalk.clientSecret',
  identityPaths: ['channels.dingtalk.clientId'],
  reconnectPaths: [
    'channels.dingtalk.clientId',
    'channels.dingtalk.enabled',
    'channels.dingtalk.allowGroups',
    'channels.dingtalk.agentId',
    'channels.dingtalk.cardTemplateId',
  ],
  hasIdentity: (s) => Boolean(s.channels.dingtalk.clientId),
}
const wecom: ManagedChannel = {
  id: 'wecom',
  secretKey: 'wecom-secret',
  secretPath: 'channels.wecom.secret',
  identityPaths: ['channels.wecom.botId'],
  reconnectPaths: [
    'channels.wecom.botId',
    'channels.wecom.enabled',
    'channels.wecom.allowGroups',
    'channels.wecom.agentId',
  ],
  hasIdentity: (s) => Boolean(s.channels.wecom.botId),
}
const weixin: ManagedChannel = {
  id: 'weixin',
  secretKey: 'weixin-bot-token',
  secretPath: 'channels.weixin.botToken',
  identityPaths: ['channels.weixin.baseUrl'],
  reconnectPaths: ['channels.weixin.enabled', 'channels.weixin.baseUrl', 'channels.weixin.agentId'],
  hasIdentity: () => true,
}
const qq: ManagedChannel = {
  id: 'qq',
  secretKey: 'qq-client-secret',
  secretPath: 'channels.qq.clientSecret',
  identityPaths: ['channels.qq.appId'],
  reconnectPaths: [
    'channels.qq.appId',
    'channels.qq.enabled',
    'channels.qq.allowGroups',
    'channels.qq.agentId',
  ],
  hasIdentity: (s) => Boolean(s.channels.qq.appId),
}

/** 本进程代管凭据的渠道 */
export const MANAGED_CHANNELS: readonly ManagedChannel[] = [feishu, dingtalk, wecom, weixin, qq]

export interface SecretField {
  channel: ManagedChannel
  /** 清空凭据时一并置空的设置字段 */
  settingsPath: string
}

/** 设置里「写这个路径 = 改这个渠道的凭据」:各渠道的密文字段 + 旧路径(feishu.appSecret,与新路径同一把钥匙) */
const SECRET_FIELDS: ReadonlyMap<string, SecretField> = new Map([
  ...MANAGED_CHANNELS.map(
    (channel) => [channel.secretPath, { channel, settingsPath: channel.secretPath }] as const,
  ),
  ['feishu.appSecret', { channel: feishu, settingsPath: 'feishu.appSecret' }] as const,
])

/** 保存前去首尾空白的设置路径:各渠道的凭据与身份字段(空白会让对端拒登:飞书 10003/10014,钉钉与企微 WS 建连同样敏感) */
export const TRIMMED_SETTING_PATHS: ReadonlySet<string> = new Set([
  ...[...SECRET_FIELDS.keys()],
  ...MANAGED_CHANNELS.flatMap((channel) => channel.identityPaths),
])

/** 这个设置路径是不是某个受管渠道的凭据 */
export function secretFieldFor(path: string): SecretField | null {
  return SECRET_FIELDS.get(path) ?? null
}

/** 按 id 取受管渠道(没有就 undefined) */
export function managedChannel(id: string): ManagedChannel | undefined {
  return MANAGED_CHANNELS.find((channel) => channel.id === id)
}

/** 改了这些设置路径就要重连对应渠道(凭据路径在 saveChannelSecret 里重连) */
const RECONNECT_ON_PATH: ReadonlyMap<string, ManagedChannel> = new Map(
  MANAGED_CHANNELS.flatMap((channel) =>
    channel.reconnectPaths.map((path) => [path, channel] as const),
  ),
)

/** 凭据齐全且开关打开 → 连;否则 → 停。保存即生效,无需重启 app。 */
export async function reconnectChannel(channel: ManagedChannel): Promise<void> {
  // 只在用户保存凭据 / 开关 / 身份字段时触发,本身就是明确的连接意图,
  // 不因「曾手动点过停止」而跳过(M3:此前保存新凭据后必须再手动点一次「连接」)
  const s = settingsService.getSettings()
  const secret = keystoreService.getSecret(channel.secretKey)
  const block = (s.channels as unknown as Record<string, { enabled?: boolean } | undefined>)[
    channel.id
  ]
  if (block?.enabled && channel.hasIdentity(s) && secret) {
    await channelManager.start(channel.id).catch((err) => {
      log('warn', 'settings', `${channel.id} channel reconnect failed: ${err}`)
    })
  } else {
    await channelManager.stop(channel.id).catch(() => {})
  }
}

/** 改了某个设置路径之后,对应的渠道要不要重连;不用就返回 null */
export function reconnectFor(path: string): Promise<void> | null {
  const channel = RECONNECT_ON_PATH.get(path)
  return channel ? reconnectChannel(channel) : null
}

/**
 * 写一个受管渠道的凭据,返回是否真的动了(原样回传占位符 = 用户没改,不动)。
 * 空串 = 删除 keystore 里的那一把(避免「输入框已空但仍在用旧凭据」的假状态);
 * 其余 = 加密存进 keystore,设置文件里留空。动了就重连。
 */
export async function saveChannelSecret(
  field: SecretField,
  value: string,
  onChanged: () => void,
): Promise<boolean> {
  if (value === SECRET_PLACEHOLDER) return false
  const { channel, settingsPath } = field
  if (value.length === 0) {
    keystoreService.deleteSecret(channel.secretKey)
    settingsService.update(settingsPath, '')
    onChanged()
    log('info', 'settings', `${settingsPath} cleared (empty input)`)
  } else {
    keystoreService.setSecret(channel.secretKey, value)
    onChanged()
    log('info', 'settings', `${settingsPath} saved to keystore (encrypted)`)
  }
  await reconnectChannel(channel)
  return true
}

/** 按 dot-path 赋值;中间哪一层不存在就什么都不做(表里写错了路径也不至于让 get 整个失败) */
function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.')
  let node: Record<string, unknown> | undefined = target
  for (const key of keys.slice(0, -1)) {
    node = node[key] as Record<string, unknown> | undefined
    if (!node || typeof node !== 'object') return
  }
  node[keys[keys.length - 1] as string] = value
}

/** settings:get 的响应里,keystore 有凭据的密文字段换成占位符(真实值不出主进程) */
export function applyManagedSecretPlaceholders(settings: UnifiedSettings): void {
  for (const [path, { channel }] of SECRET_FIELDS) {
    if (keystoreService.getSecret(channel.secretKey)) {
      setPath(settings as unknown as Record<string, unknown>, path, SECRET_PLACEHOLDER)
    }
  }
}

/** 恢复默认设置:清掉全部受管渠道的凭据 */
export function clearManagedCredentials(): void {
  for (const channel of MANAGED_CHANNELS) keystoreService.deleteSecret(channel.secretKey)
}

/** 恢复默认设置:停掉全部受管渠道的长连接(飞书的那条由 feishuBotService 管,其余经 ChannelManager) */
export async function stopManagedChannels(): Promise<void> {
  await feishuBotService.stop().catch(() => {})
  for (const channel of MANAGED_CHANNELS) {
    if (channel.id === feishu.id) continue
    await channelManager.stop(channel.id).catch(() => {})
  }
}
