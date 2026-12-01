// =============================================================
// 出厂重置 — 清空班级/学生/对话/成绩/记忆/模型密钥/设置
// 成功后必须重启应用，渲染端还需清 localStorage 首用向导标记。
// 不删除 backups/ 与仓库旁的 .app-data.backup-* / .eaa-data.backup-*。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { emptyDir } from '../utils/empty-dir'
import { log, setLogLevel } from '../utils/logger'
import { invalidateClassContextCache } from './agent/class-context'
import { feishuBotService } from './channels/adapters/feishu/connection'
import { cronService } from './cron-service'
import { dbService } from './db-service'
import { ensureDataDirStructure } from './eaa/legacy-migration'
import { eaaBridge } from './eaa-bridge'
import { keystoreService } from './keystore-service'
import { getAppPaths, resolveAppDataDir } from './paths'
import { settingsService } from './settings-service'
import { syncNativeTheme } from './theme-service'
import { updateTray } from './tray-service'

/** 删除文件，不存在则忽略。 */
async function unlinkIfExists(filePath: string): Promise<void> {
  try {
    await fsp.unlink(filePath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') throw err
  }
}

/** 清空全部业务数据并恢复默认设置。调用方随后应 relaunch。 */
export async function factoryResetAll(): Promise<void> {
  await dbService.close()
  eaaBridge.shutdown()

  const paths = getAppPaths()
  await unlinkIfExists(paths.dbPath)
  await unlinkIfExists(`${paths.dbPath}-wal`)
  await unlinkIfExists(`${paths.dbPath}-shm`)
  // 防呆: 旧位置迁移是复制不删源 — 只删新路径的话,重启时
  // legacy 存在且新库缺失 → 整库复制回来,班级/聊天复活。一并清除。
  const legacyDb = path.join(app.getPath('userData'), 'workstation.db')
  if (legacyDb !== paths.dbPath) {
    await unlinkIfExists(legacyDb)
    await unlinkIfExists(`${legacyDb}-wal`)
    await unlinkIfExists(`${legacyDb}-shm`)
  }

  await emptyDir(paths.eaaDataDir)
  const schemaDir = path.join(path.dirname(paths.eaaDataDir), 'schema')
  ensureDataDirStructure(paths.eaaDataDir, schemaDir)

  await emptyDir(paths.academicsDir)
  await emptyDir(paths.gradingDir)
  await emptyDir(paths.profilesDir)
  await emptyDir(paths.memoryDir)
  await emptyDir(paths.userSkillsDir)
  await emptyDir(path.join(resolveAppDataDir(), 'webui-uploads'))
  await emptyDir(path.join(resolveAppDataDir(), 'internal-host-uploads'))

  const userData = app.getPath('userData')
  // batch165: 先清内存与挂起写盘,再删文件 —— 顺序反过来时,重置前刚点过的
  // toggle 会在 500ms 节流到点后把旧任务重新写回 cron.user.json,教师看到
  // "重置成功"、重启后定时任务复活。overrides 文件同样要删(自动任务的
  // 启用/删除状态属于用户数据,重置后不应保留)。
  const removedTasks = cronService.resetScheduleStateForFactoryReset()
  await unlinkIfExists(path.join(userData, 'cron.user.json'))
  await unlinkIfExists(path.join(userData, 'cron-logs.jsonl'))
  await unlinkIfExists(path.join(userData, 'cron.schedule-overrides.json'))

  settingsService.reset()
  await settingsService.flush()

  await keystoreService.ready()
  await keystoreService.clearAll()

  invalidateClassContextCache()

  await feishuBotService.stop().catch(() => {})
  // 阶段 2: 钉钉频道一并停止(keystore 已 clearAll,凭证同时清空)
  const { dingtalkBotService } = await import('./channels/adapters/dingtalk/connection')
  await dingtalkBotService.stop().catch(() => {})
  // 阶段 3: 企微频道同上
  const { wecomBotService } = await import('./channels/adapters/wecom/connection')
  await wecomBotService.stop().catch(() => {})

  // batch166: 其余属于"用户数据"的残留 —— 原实现只清了主数据目录与 cron 文件,
  // 以下内容在"出厂重置"后仍留在 userData 里:
  //   - mcp.user.yaml:MCP 服务器配置(含 env 里的第三方密钥)；
  //   - agents.user.yaml:Agent 开关/模型覆盖；
  //   - channels/:各渠道状态(如微信长轮询游标、context token)与收到的文件；
  //   - feishu-files/:飞书渠道收到的附件。
  // 放在**渠道全部停止之后**删,避免停止过程回写状态文件。
  await unlinkIfExists(path.join(userData, 'mcp.user.yaml'))
  await unlinkIfExists(path.join(userData, 'agents.user.yaml'))
  await emptyDir(path.join(userData, 'channels'))
  await emptyDir(path.join(userData, 'feishu-files'))

  app.setLoginItemSettings({ openAtLogin: false })
  const newSettings = settingsService.getSettings()
  updateTray(newSettings.general.minimizeToTray)
  setLogLevel(newSettings.general.logLevel)
  syncNativeTheme()
  cronService.registerBitableSync()
  cronService.registerAutoBackup()
  log('info', 'factory-reset', `出厂重置完成;清掉 ${removedTasks} 个用户定时任务`)
}
