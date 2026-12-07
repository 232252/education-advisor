// =============================================================
// 设置 IPC 处理器
// 重构 (v2):
//   - minimizeToTray 变化时立即调用 updateTray 实时生效
//   - feishu.appSecret 变化时记录安全警告
//   - telemetry/autoUpdate 等"待实现"字段不报错(让 UI 安静保存)
// batch266:渠道那部分(凭据进 keystore / get 的占位符 / 重连 / 恢复默认时的清理)收进
//   settings-channels.ts 的一张表;写处理器的顺序是「去空白 → 渠道凭据 → 校验 → 落盘 → 联动」,
//   每一步一个小函数。
// =============================================================

import { isDshImChannel } from '@shared/dsh-im-channels'
import * as IPC from '@shared/ipc-channels'
import { THINKING_LEVELS } from '@shared/thinking-levels'
import type { UnifiedSettings } from '@shared/types'
import { app, type BrowserWindow } from 'electron'
import { isAgentWritableSettingPath } from '../services/agent/agent-setting-allowlist'
import { channelKeystoreKey, channelManager } from '../services/channels/manager'
import { cronService } from '../services/cron-service'
import { TtlLruCache } from '../services/eaa-cache'
import { keystoreService } from '../services/keystore-service'
import {
  allowsInsecureRemoteRelay,
  normalizeRemoteRelayUrl,
  remoteAccessService,
  validateRemoteRelayUrl,
} from '../services/remote-access'
import { settingsService } from '../services/settings-service'
import { syncNativeTheme } from '../services/theme-service'
import { updateTray } from '../services/tray-service'
import { parseHhMm } from '../services/webui/schedule'
import {
  LEGACY_CF_TUNNEL_SECRET_KEY,
  WEBUI_ACCESS_TOKEN_KEY,
  WEBUI_OWNER_TOKEN_KEY,
} from '../services/webui/security'
import { webUiService } from '../services/webui-service'
import { log, setLogLevel } from '../utils/logger'
import { handleIpc, isWebUiNativeDeniedEvent } from './handle'
import {
  applyManagedSecretPlaceholders,
  clearManagedCredentials,
  managedChannel,
  reconnectChannel,
  reconnectFor,
  SECRET_PLACEHOLDER,
  saveChannelSecret,
  secretFieldFor,
  stopManagedChannels,
  TRIMMED_SETTING_PATHS,
} from './settings-channels'

/**
 * PERF: settings:get 响应缓存
 * settings:get 被多个页面/组件在挂载时调用,而 settingsService.getSettings()
 * 内部每次 structuredClone(this.settings) 有 O(n) 开销,且每次都要重查 keystore。
 * 缓存最终响应(含 __keystore__ 占位符),TTL 2s 短缓存,set/reset 后立即失效。
 */
const settingsGetCache = new TtlLruCache<UnifiedSettings>({ ttlMs: 2_000, maxEntries: 4 })

/** 出厂重置后让 settings:get 不再返回旧快照 */
export function invalidateSettingsGetCache(): void {
  settingsGetCache.clear()
}

/**
 * 枚举字段校验表 (Bug R28-1 修复)
 * 对 UI 中使用 <select> 组件的字段,限制为合法的枚举值。
 * 防止 settings.set 接受任意字符串(如 "INVALID_THEME_XYZ")导致配置损坏。
 */
const ENUM_VALIDATORS: Record<string, readonly string[]> = {
  'general.theme': ['dark', 'light', 'system'],
  'general.language': ['zh-CN', 'en-US', 'zh', 'en'],
  'general.closeBehavior': ['ask', 'tray', 'exit'],
  'general.logLevel': ['debug', 'info', 'warn', 'error', 'off'],
  'general.webUiMode': ['off', 'always', 'scheduled'],
  'general.webUiProtocol': ['http', 'https'],
  'general.webUiBind': ['loopback', 'lan', 'all'],
  'chat.steeringMode': ['all', 'one-at-a-time'],
  'chat.followUpMode': ['all', 'one-at-a-time'],
  'chat.thinkingLevel': THINKING_LEVELS,
  'channels.feishu.domain': ['feishu', 'lark'],
}

/** 改了之后要让网页服务重新同步的设置路径 */
const WEBUI_SYNC_PATHS: ReadonlySet<string> = new Set([
  'general.webUiMode',
  'general.webUiPort',
  'general.webUiScheduleStart',
  'general.webUiScheduleEnd',
  'general.webUiScheduleDays',
  'general.timezone',
  'general.webUiProtocol',
  'general.webUiBind',
  'general.webUiIpv6',
  'general.webUiTlsCertPath',
  'general.webUiTlsKeyPath',
])

const REMOTE_SYNC_PATHS: ReadonlySet<string> = new Set([
  'general.remoteAccessEnabled',
  'general.remoteRelaySelfHosted',
  'general.remoteRelayUrl',
  'general.remoteAccessAllowRelay',
])

function remoteRelayValidationOptions() {
  return { allowInsecureHttp: allowsInsecureRemoteRelay(process.env, app.isPackaged) }
}

type Rejection = { success: false; error: string }

/**
 * 取值校验:枚举字段只收合法值(Bug R28-1),网页服务的几个字段各有格式。通过返回 null。
 * 放在服务自己的类型校验之前:服务只认类型,认不得「端口范围」这种约束。
 */
export function validateSettingValue(path: string, value: unknown): Rejection | null {
  const allowedValues = ENUM_VALIDATORS[path]
  if (allowedValues && typeof value === 'string' && !allowedValues.includes(value)) {
    log(
      'warn',
      'settings',
      `Rejected invalid enum value for ${path}: ${value} (allowed: ${allowedValues.join(', ')})`,
    )
    return {
      success: false,
      error: `Invalid value "${value}" for ${path}. Allowed: ${allowedValues.join(', ')}`,
    }
  }

  if (path === 'general.webUiPort') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1024 || value > 65535) {
      return { success: false, error: 'webUiPort must be an integer between 1024 and 65535' }
    }
  }
  if (path === 'general.webUiScheduleStart' || path === 'general.webUiScheduleEnd') {
    if (typeof value !== 'string' || !parseHhMm(value)) {
      return { success: false, error: `${path} must be HH:mm` }
    }
  }
  if (path === 'general.webUiScheduleDays') {
    if (
      !Array.isArray(value) ||
      value.some((d) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)
    ) {
      return { success: false, error: 'webUiScheduleDays must be integers 0-6' }
    }
  }
  if (path === 'general.webUiIpv6' && typeof value !== 'boolean') {
    return { success: false, error: 'webUiIpv6 must be boolean' }
  }
  if (
    (path === 'general.remoteAccessEnabled' ||
      path === 'general.remoteRelaySelfHosted' ||
      path === 'general.remoteAccessAllowRelay' ||
      path === 'general.labEnabled') &&
    typeof value !== 'boolean'
  ) {
    return { success: false, error: `${path} must be boolean` }
  }
  if (path === 'general.remoteRelayUrl') {
    const error = validateRemoteRelayUrl(value, remoteRelayValidationOptions())
    if (error) return { success: false, error }
  }
  return null
}

const feishuChannel = managedChannel('feishu')

/** 落盘之后「改了就要联动」的动作,每种路径一处。模块级:设置界面与对话工具的写入走同一条路径。 */
async function applySettingSideEffects(path: string, value: unknown): Promise<void> {
  // 开机启动:同步到系统登录项
  if (path === 'general.autoStart' && typeof value === 'boolean') {
    app.setLoginItemSettings({ openAtLogin: value })
  }

  // 托盘:实时创建/销毁(原版只启动时读一次,改了不生效)
  if (path === 'general.minimizeToTray' && typeof value === 'boolean') {
    updateTray(value)
  }

  // 飞书 appId 新旧两条路径互为镜像:出站集成读 feishu.*,统一频道链路读 channels.feishu.*(M4)。
  // 保存即重连长连接(appSecret 从 keystore 读取)
  if (path === 'feishu.appId') {
    if (typeof value === 'string') {
      settingsService.update('channels.feishu.appId', value)
      settingsGetCache.clear()
    }
    if (feishuChannel) await reconnectChannel(feishuChannel)
    return
  }
  if (path === 'channels.feishu.appId' || path === 'channels.feishu.domain') {
    const s = settingsService.getSettings()
    settingsService.update('feishu.appId', s.channels.feishu.appId)
    settingsService.update('feishu.domain', s.channels.feishu.domain)
    settingsGetCache.clear()
    // appId 变了要重连;domain 只影响镜像(连接建立时读的是 channels.feishu.*)
    if (path === 'channels.feishu.appId' && feishuChannel) await reconnectChannel(feishuChannel)
    return
  }

  // 其余渠道:开关 / 身份字段 / 群聊策略变了就重连(哪条路径对应哪个渠道见 settings-channels)
  await reconnectFor(path)

  // T5: 日志级别:实时切换
  if (path === 'general.logLevel' && typeof value === 'string') {
    setLogLevel(value as 'debug' | 'info' | 'warn' | 'error' | 'off')
    log('info', 'settings', `logLevel changed to ${value}`)
  }

  // 适配 Electron 33/36: 主题变化时同步到 nativeTheme,
  // 让原生 UI (托盘菜单/系统对话框) 实时跟随
  if (path === 'general.theme') {
    syncNativeTheme()
  }

  // T5: 对话日志开关变化
  if (path === 'chat.conversationLogging' && typeof value === 'boolean') {
    log('info', 'settings', `chat.conversationLogging changed to ${value}`)
  }

  // F2 修复: bitableSync 开关/间隔变化后联动 cron 任务(保存即生效,无需重启)。
  // registerBitableSync 已改为幂等 upsert: enabled → 按当前 syncInterval 重建;
  // disabled → 移除既有 __feishu__ 任务。cron-service 不 import 本文件,无循环依赖。
  if (path === 'feishu.bitableSync.enabled' || path === 'feishu.bitableSync.syncInterval') {
    cronService.registerBitableSync()
  }

  // M33: 定时自动备份开关/cron 表达式变化后联动 cron 任务(照抄 bitableSync 联动模式)。
  // registerAutoBackup 幂等 upsert: enabled → 按当前 autoBackupCron 重建(改表达式重绑);
  // disabled → 移除既有 auto-backup 任务(关闭开关任务消失)。
  if (path === 'backup.autoBackupEnabled' || path === 'backup.autoBackupCron') {
    cronService.registerAutoBackup()
  }

  if (WEBUI_SYNC_PATHS.has(path)) {
    void webUiService.syncFromSettings()
  }
  if (REMOTE_SYNC_PATHS.has(path)) {
    await remoteAccessService.syncFromSettings()
  }
}

/**
 * 设置落盘的正规写入路径:中继地址归一化 → 取值校验 → 落盘 → 联动。
 * 设置界面与对话工具(app_set_setting,只认 AGENT_WRITABLE_SETTING_PATHS 里的键)都走这里,
 * 校验或联动规则改了两边同时生效。返回拒绝原因;null 表示已写入。
 */
async function writeSetting(path: string, value: unknown): Promise<Rejection | null> {
  // Bug R28-1 修复: 枚举字段与网页服务字段的取值校验,拒绝非法值
  if (path === 'general.remoteRelayUrl' && typeof value === 'string') {
    value = value.trim()
    const normalized = normalizeRemoteRelayUrl(value, remoteRelayValidationOptions())
    if (normalized) value = normalized.url
  }
  const rejection = validateSettingValue(path, value)
  if (rejection) return rejection

  // 插件没接管的渠道:secret 同样进 keystore,设置文件里只留空串
  const localSecret = localChannelSecretPath(path)
  if (localSecret && typeof value === 'string') {
    if (value === SECRET_PLACEHOLDER) return null
    const key = channelKeystoreKey(localSecret.id, localSecret.field)
    if (value.length === 0) keystoreService.deleteSecret(key)
    else keystoreService.setSecret(key, value)
    settingsService.update(path, '')
    settingsGetCache.clear()
    await applyLocalChannel(localSecret.id)
    return null
  }

  settingsService.update(path, value)
  // PERF: set 后让 get 缓存失效,下次 get 重新读取最新值
  settingsGetCache.clear()
  const localChannel = /^channels\.([a-z0-9-]+)\./.exec(path)
  if (localChannel && !isDshImChannel(localChannel[1])) {
    await applyLocalChannel(localChannel[1])
  }

  await applySettingSideEffects(path, value)
  return null
}

/** app_set_setting 的入口:先过白名单(表在 agent-setting-allowlist),再走与设置界面同一条写入路径。 */
export async function writeAgentSetting(path: string, value: unknown): Promise<Rejection | null> {
  if (!isAgentWritableSettingPath(path)) {
    return { success: false, error: `对话工具不能修改设置项 ${path}` }
  }
  return writeSetting(path, value)
}

export function registerSettingsHandlers(_win: BrowserWindow) {
  // 启动时同步 autoStart 设置到系统
  const currentSettings = settingsService.getSettings()
  app.setLoginItemSettings({ openAtLogin: currentSettings.general.autoStart })

  // H-9 修复: 加 try-catch
  handleIpc(IPC.IPC_SETTINGS_GET, async (event) => {
    // PERF: 命中缓存直接返回(避免 structuredClone + keystore 查询)
    const cached = settingsGetCache.get('response')
    if (cached) {
      if (!isWebUiNativeDeniedEvent(event)) return cached
      const remote = structuredClone(cached)
      remote.general.dataDir = ''
      remote.general.webUiTlsCertPath = ''
      remote.general.webUiTlsKeyPath = ''
      return remote
    }
    const settings = settingsService.getSettings()
    // keystore 里有凭据的密文字段用占位符回显(真实密钥不返回)
    applyManagedSecretPlaceholders(settings)
    applyLocalChannelSecretPlaceholders(settings)
    settingsGetCache.set('response', settings)
    if (!isWebUiNativeDeniedEvent(event)) return settings
    const remote = structuredClone(settings)
    remote.general.dataDir = ''
    remote.general.webUiTlsCertPath = ''
    remote.general.webUiTlsKeyPath = ''
    return remote
  })

  // H-9 修复: 加顶层 try-catch,确保任何异常都返回结构化错误
  handleIpc(
    IPC.IPC_SETTINGS_SET,
    async (_e, path: string, value: unknown) => {
      // 凭据 / 身份字段统一去首尾空白(粘贴带入的空格 / 换行会让对端拒登)
      if (typeof value === 'string' && TRIMMED_SETTING_PATHS.has(path)) {
        value = value.trim()
      }

      // 受管渠道的凭据:只进 keystore,不写 settings.json(占位符 / 清空 / 新值三种情况都在里面)
      const secretField = secretFieldFor(path)
      if (secretField && typeof value === 'string') {
        await saveChannelSecret(secretField, value, () => settingsGetCache.clear())
        return { success: true }
      }

      // 归一化 → 校验 → 落盘 → 联动 (与对话工具里的 app_set_setting 同一条路径)
      const rejection = await writeSetting(path, value)
      return rejection ?? { success: true }
    },
    {
      onError: (msg) => ({ success: false, error: msg }),
      label: (p: string) => `settings:set failed for "${p}"`,
    },
  )

  // H-9 修复: 加 try-catch
  handleIpc(IPC.IPC_SETTINGS_RESET, async () => {
    settingsService.reset()
    // PERF: reset 后让 get 缓存失效
    settingsGetCache.clear()
    // 重置时清除 keystore 里的渠道凭据(按 settings-channels 的那张表:飞书 / 钉钉 / 企微 / 微信 / QQ)
    clearManagedCredentials()
    for (const info of channelManager.list()) {
      if (isDshImChannel(info.manifest.id) || info.manifest.comingSoon) continue
      for (const field of info.manifest.configSchema) {
        if (field.type !== 'secret') continue
        keystoreService.deleteSecret(channelKeystoreKey(info.manifest.id, field.name))
      }
      await channelManager.stop(info.manifest.id, { userInitiated: true }).catch(() => {})
    }
    keystoreService.deleteSecret(WEBUI_ACCESS_TOKEN_KEY)
    keystoreService.deleteSecret(WEBUI_OWNER_TOKEN_KEY)
    keystoreService.deleteSecret(LEGACY_CF_TUNNEL_SECRET_KEY)
    // batch247:keystore 里的 WebUI 令牌删了,服务内存里那份也要丢——否则本次会话里旧令牌仍有效
    webUiService.forgetAccessToken()
    // 远程访问先 revoke/关 Agent/网关，再删除 safeStorage 中的设备私钥。
    await remoteAccessService.reset()
    // 重置后停止受管渠道的长连接
    await stopManagedChannels()
    // 重置后也要同步 autoStart(默认 false)
    app.setLoginItemSettings({ openAtLogin: false })
    // 重置后也要重建托盘
    const newSettings = settingsService.getSettings()
    updateTray(newSettings.general.minimizeToTray)
    // T5: 重置后恢复 logLevel
    setLogLevel(newSettings.general.logLevel)
    // 适配 Electron 33/36: 重置后同步 nativeTheme 到默认主题
    syncNativeTheme()
    // F2 修复: 重置后 bitableSync 回到默认关闭,联动移除既有 __feishu__ cron 任务
    cronService.registerBitableSync()
    // M33: 重置后 autoBackupEnabled 回到默认关闭,联动移除既有 auto-backup cron 任务
    cronService.registerAutoBackup()
    void webUiService.syncFromSettings()
    log('info', 'settings', `settings reset; logLevel=${newSettings.general.logLevel}`)
    return { success: true }
  })

  console.log('[IPC] Settings handlers registered')
}

/** 插件没接管的渠道，secret 进 keystore，设置文件里只留空串。 */
function localChannelSecretPath(path: string): { id: string; field: string } | null {
  const match = /^channels\.([a-z0-9-]+)\.([A-Za-z0-9]+)$/.exec(path)
  if (!match) return null
  const id = match[1] ?? ''
  const field = match[2] ?? ''
  if (!id || !field || isDshImChannel(id)) return null
  const adapter = channelManager.getAdapter(id)
  const spec = adapter?.manifest.configSchema.find((item) => item.name === field)
  if (spec?.type !== 'secret') return null
  return { id, field }
}

function applyLocalChannelSecretPlaceholders(settings: UnifiedSettings): void {
  const channels = settings.channels as unknown as Record<string, Record<string, string>>
  for (const info of channelManager.list()) {
    if (isDshImChannel(info.manifest.id) || info.manifest.comingSoon) continue
    const block = channels[info.manifest.id]
    if (!block) continue
    for (const field of info.manifest.configSchema) {
      if (field.type !== 'secret') continue
      if (keystoreService.getSecret(channelKeystoreKey(info.manifest.id, field.name))) {
        block[field.name] = SECRET_PLACEHOLDER
      }
    }
  }
}

/** 配置写完后按开关连接。还没填齐时 start 会拒绝，这里只记一笔。 */
async function applyLocalChannel(id: string): Promise<void> {
  if (isDshImChannel(id) || !channelManager.getAdapter(id)) return
  try {
    if (channelManager.isEnabled(id)) await channelManager.start(id)
    else await channelManager.stop(id, { userInitiated: true })
  } catch (err) {
    log('info', 'settings', `local channel '${id}' left disconnected: ${err}`)
  }
}
