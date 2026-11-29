// =============================================================
// Backup Service — 全量数据备份/恢复
//
// 备份范围(白名单,逻辑名 → 运行时路径,兼容开发/打包两种模式):
//   settings.json        → {userData}/settings.json
//   eaa-data/**          → eaaBridge.getDataDir()/** (排除 .lock 锁文件)
//   workstation.db(-wal/-shm) → dbService.getDbPath()
//   cron-logs.jsonl      → {userData}/cron-logs.jsonl
//   cron.user.json       → {userData}/cron.user.json
//
// zip 内含 manifest.json(app 标识/版本/格式版本/文件清单),恢复时校验。
// 恢复流程: 校验 → 恢复前安全备份 → 关闭 db/EAA → 替换文件 → 要求重启。
// 自动备份: 每小时检查一次设置,间隔到期则备份到 {userData}/backups/,
//           超出保留份数自动清理最旧的。
// =============================================================

import type { Dirent } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { AutoBackupInfo } from '@shared/api/backup'

// backup-handlers 经由本模块引用该类型(单一来源仍在 @shared/api/backup)
export type { AutoBackupInfo }

import { app } from 'electron'
import { atomicWrite } from '../utils/atomic-write'
import { formatTimestampFileSafe } from '../utils/format-timestamp'
import { createZip, isSafeEntryName, readZipFile } from '../utils/zip'
import { resumeCronWrites, suspendCronWrites } from './cron/write-gate'
import { dbService } from './db-service'
import { eaaBridge } from './eaa-bridge'
import { getAppPaths } from './paths'
import { settingsService } from './settings-service'

const APP_ID = 'education-advisor'
const FORMAT_VERSION = 1
const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1000 // 每小时检查一次

export interface BackupManifest {
  app: string
  appVersion: string
  formatVersion: number
  createdAt: string
  files: Array<{ name: string; size: number }>
}

export interface CreateBackupResult {
  files: number
  bytes: number
}

interface LogicalFile {
  /** zip 内的相对路径(正斜杠) */
  name: string
  /** 磁盘绝对路径 */
  absPath: string
}

function backupsDir(): string {
  return path.join(app.getPath('userData'), 'backups')
}

/** 递归收集目录下所有文件(排除 .lock 等运行时锁文件),返回 [zipName, absPath] */
async function walkDir(dir: string, prefix: string, out: LogicalFile[]): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return // 目录不存在 → 跳过
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name)
    if (e.isDirectory()) {
      await walkDir(abs, `${prefix}${e.name}/`, out)
    } else if (e.isFile()) {
      if (e.name === '.lock') continue // EAA 运行时锁,恢复时由启动流程重建
      out.push({ name: `${prefix}${e.name}`, absPath: abs })
    }
  }
}

/** 收集备份白名单文件(运行时实际路径) */
async function collectBackupFiles(): Promise<LogicalFile[]> {
  const userData = app.getPath('userData')
  const files: LogicalFile[] = []

  files.push({ name: 'settings.json', absPath: path.join(userData, 'settings.json') })

  await walkDir(eaaBridge.getDataDir(), 'eaa-data/', files)

  // R2-17: 学业/档案与 SQLite 同层(appDataDir),须纳入备份——
  // 此前它们在 userData/eaa-data/ 且 dev 分叉,备份只走 eaa-data 会漏
  const appPaths = getAppPaths()
  await walkDir(appPaths.academicsDir, 'academics/', files)
  await walkDir(appPaths.profilesDir, 'profiles/', files)
  // P5: AI 批改子系统(任务 JSON + 试卷扫描件)与学业同层,一并入备份
  await walkDir(appPaths.gradingDir, 'grading/', files)

  const dbPath = dbService.getDbPath()
  if (dbPath) {
    files.push({ name: 'workstation.db', absPath: dbPath })
    // WAL/SHM 是 SQLite 热备份必需的伴随文件(可能不存在,打包时跳过)
    files.push({ name: 'workstation.db-wal', absPath: `${dbPath}-wal` })
    files.push({ name: 'workstation.db-shm', absPath: `${dbPath}-shm` })
  }

  files.push({ name: 'cron-logs.jsonl', absPath: path.join(userData, 'cron-logs.jsonl') })
  files.push({ name: 'cron.user.json', absPath: path.join(userData, 'cron.user.json') })
  // batch98: 自动任务(agent-schedule-*)的启用/删除覆盖 — 漏备份则恢复后
  // 已删任务被 yaml sync 重建、已关的自动提醒重新启用外发。
  files.push({
    name: 'cron.schedule-overrides.json',
    absPath: path.join(userData, 'cron.schedule-overrides.json'),
  })

  return files
}

/** 打包当前核心数据为 zip 写到 destPath(原子写入) */
export async function createBackup(destPath: string): Promise<CreateBackupResult> {
  // batch180: 与恢复互斥 —— 恢复是逐文件替换,窗口里读到的文件集合是"新旧混合",
  // 打出来的包自己都不敢用,还会进 backups/ 参与保留策略(挤掉健康旧备份);
  // 自动备份定时任务只受 suspendCronWrites 暂停写盘,任务本身仍会到点,
  // 所以这层闸门必须在这里。
  if (restoring) throw new Error('正在恢复备份,暂不能创建备份')
  if (backupInFlight) throw new Error('已有备份正在创建,请稍后再试')
  backupInFlight = true
  try {
    return await createBackupInner(destPath)
  } finally {
    backupInFlight = false
  }
}

async function createBackupInner(destPath: string): Promise<CreateBackupResult> {
  // settings 节流写盘 → 备份前 flush,确保 zip 里是最新设置
  await settingsService.flush().catch((err) => {
    console.warn('[Backup] settings flush before backup failed:', err)
  })

  // batch53: 热备 WAL 撕裂防护 — 收集前把 WAL 合并回主库(TRUNCATE),
  // db 文件自身成为一致快照;失败不阻断(尽力而为,伴随文件仍入包)。
  try {
    dbService.checkpointWal()
  } catch (err) {
    console.warn('[Backup] WAL checkpoint before backup failed:', err)
  }

  const logical = await collectBackupFiles()
  const entries: Array<{ name: string; data: Buffer }> = []
  const manifestFiles: BackupManifest['files'] = []

  for (const f of logical) {
    let data: Buffer
    try {
      data = await fsp.readFile(f.absPath)
    } catch {
      continue // 文件不存在(如 -wal/-shm) → 跳过
    }
    entries.push({ name: f.name, data })
    manifestFiles.push({ name: f.name, size: data.length })
  }

  if (entries.length === 0) {
    throw new Error('no backupable data found (data directory empty?)')
  }

  const manifest: BackupManifest = {
    app: APP_ID,
    appVersion: app.getVersion(),
    formatVersion: FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    files: manifestFiles,
  }
  entries.push({
    name: 'manifest.json',
    data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'),
  })

  const zipBuf = createZip(entries)
  await atomicWrite(destPath, zipBuf)
  return { files: entries.length - 1, bytes: zipBuf.length }
}

/** 列出 {userData}/backups/ 下的备份(按时间倒序) */
export async function listAutoBackups(): Promise<AutoBackupInfo[]> {
  const dir = backupsDir()
  let names: string[]
  try {
    names = await fsp.readdir(dir)
  } catch {
    return []
  }
  const infos: AutoBackupInfo[] = []
  for (const name of names) {
    if (!name.endsWith('.zip')) continue
    if (!isSafeEntryName(name)) continue
    try {
      const stat = await fsp.stat(path.join(dir, name))
      if (!stat.isFile()) continue
      infos.push({
        fileName: name,
        sizeBytes: stat.size,
        createdAt: stat.mtimeMs,
        kind: name.startsWith('pre-restore-') ? 'pre-restore' : 'auto',
      })
    } catch {}
  }
  infos.sort((a, b) => b.createdAt - a.createdAt)
  return infos
}

/** 删除 backups/ 下的一个备份文件(仅接受纯文件名,拒绝路径) */
export async function deleteAutoBackup(fileName: string): Promise<void> {
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
    throw new Error(`invalid backup file name: ${fileName}`)
  }
  if (!fileName.endsWith('.zip')) throw new Error('not a backup zip')
  await fsp.unlink(path.join(backupsDir(), fileName))
}

/** 超出 keep 份数时清理最旧的备份 */
export async function pruneBackups(keep: number): Promise<number> {
  // 防呆(数据丢失级): NaN < 1 为 false,旧逻辑放行后 slice(NaN) 从头切 → 清空全部备份。
  // settings.json 的 backup.keep 经 ?? 只挡 null/undefined,损坏值(NaN/Infinity/小数)
  // 会直达这里 — 非有限数回退 1,小数向下取整,再钳到 ≥1。
  const normalized = Number.isFinite(keep) ? Math.floor(keep) : 1
  const effectiveKeep = Math.max(1, normalized)
  const infos = await listAutoBackups()
  // batch79: pre-restore 是恢复失败时唯一兜底,不参与按 mtime 逐出 —
  // 否则默认 keep 份每日备份会在数天后把安全网自动删掉,用户恢复坏备份后再无回退。
  const autos = infos.filter((b) => b.kind === 'auto')
  let removed = 0
  for (const info of autos.slice(effectiveKeep)) {
    try {
      await deleteAutoBackup(info.fileName)
      removed++
    } catch {
      // 单个删除失败不阻塞
    }
  }
  return removed
}

/** 校验 manifest 合法性(拒绝非本应用的 zip) */
export function validateManifest(m: unknown): BackupManifest {
  if (typeof m !== 'object' || m === null) throw new Error('manifest missing or not an object')
  const man = m as Record<string, unknown>
  if (man.app !== APP_ID) throw new Error(`not an ${APP_ID} backup (app=${String(man.app)})`)
  if (man.formatVersion !== FORMAT_VERSION) {
    throw new Error(`unsupported backup format version: ${String(man.formatVersion)}`)
  }
  if (!Array.isArray(man.files)) throw new Error('manifest.files missing')
  return m as BackupManifest
}

/** zip 条目逻辑名 → 恢复目标绝对路径(白名单映射,未知条目拒绝) */
function mapEntryToTarget(name: string): string {
  const userData = app.getPath('userData')
  if (name.startsWith('eaa-data/')) {
    const rel = name.slice('eaa-data/'.length)
    if (!isSafeEntryName(rel)) throw new Error(`unsafe eaa-data entry: ${name}`)
    return path.join(eaaBridge.getDataDir(), ...rel.split('/'))
  }
  // R2-17 打包了 academics/profiles 但恢复映射遗漏,恢复含学业/档案数据的
  // 备份会抛 unknown entry — 补齐;grading/ 随批改子系统同一批登记
  const appPaths = getAppPaths()
  const dirPrefixes: Array<[string, string]> = [
    ['academics/', appPaths.academicsDir],
    ['profiles/', appPaths.profilesDir],
    ['grading/', appPaths.gradingDir],
  ]
  for (const [prefix, dir] of dirPrefixes) {
    if (name.startsWith(prefix)) {
      const rel = name.slice(prefix.length)
      if (!isSafeEntryName(rel)) throw new Error(`unsafe ${prefix} entry: ${name}`)
      return path.join(dir, ...rel.split('/'))
    }
  }
  const dbPath = dbService.getDbPath()
  if (name === 'workstation.db') {
    if (!dbPath) throw new Error('workstation.db has no runtime path')
    return dbPath
  }
  if (name === 'workstation.db-wal' || name === 'workstation.db-shm') {
    if (!dbPath) throw new Error(`${name} has no runtime path`)
    return `${dbPath}${name.slice('workstation.db'.length)}`
  }
  if (
    name === 'settings.json' ||
    name === 'cron-logs.jsonl' ||
    name === 'cron.user.json' ||
    name === 'cron.schedule-overrides.json'
  ) {
    return path.join(userData, name)
  }
  throw new Error(`unknown backup entry: ${name}`)
}

interface RestoreResult {
  restoredFiles: number
  safetyBackupPath: string
}

/**
 * batch74: 恢复进行中标志 — 恢复逐文件替换期间自动备份若触发,会读到
 * 新旧混合文件产出撕裂备份,且 settingsService.update 用旧内存覆盖恢复值。
 * 恢复期间 runAutoBackupOnce 跳过(与 autoRunning 自重叠防护互补)。
 */
let restoring = false
/** batch180: 是否有备份产出在途(与 restoring 互斥,见 createBackup 注释) */
let backupInFlight = false

/** 从 zip 恢复:校验 → 安全备份 → 关闭 db/EAA → 替换文件。成功后必须重启。 */
export async function restoreFromZip(zipPath: string): Promise<RestoreResult> {
  if (restoring) throw new Error('已有恢复正在进行,请等待完成后再试')
  // batch180: 备份在途时恢复会读到写了一半的 zip / 半份数据
  if (backupInFlight) throw new Error('正在创建备份,请稍后再试恢复')
  restoring = true
  try {
    return await restoreFromZipInner(zipPath)
  } finally {
    restoring = false
  }
}

async function restoreFromZipInner(zipPath: string): Promise<RestoreResult> {
  const entries = await readZipFile(zipPath)
  const manifestEntry = entries.find((e) => e.name === 'manifest.json')
  if (!manifestEntry) throw new Error('manifest.json not found in backup')
  try {
    validateManifest(JSON.parse(manifestEntry.data.toString('utf-8')))
  } catch (err) {
    throw err instanceof Error ? err : new Error(String(err))
  }

  // 1. 恢复前安全备份(即使 zip 本身有问题,当前数据已有兜底)
  await fsp.mkdir(backupsDir(), { recursive: true })
  const safetyBackupPath = path.join(backupsDir(), `pre-restore-${formatTimestampFileSafe()}.zip`)
  // 恢复自己的安全备份属于恢复流程内部动作,直接走 inner 绕过互斥闸门
  await createBackupInner(safetyBackupPath)

  // 2. 逐条目校验映射 + 对应数据(替换任何文件之前先全部校验,失败则零改动)
  const dataEntries = entries.filter((e) => e.name !== 'manifest.json')
  const targets = dataEntries.map((e) => ({
    name: e.name,
    data: e.data,
    target: mapEntryToTarget(e.name),
  }))

  // 3. 关闭数据持有者(Windows 上文件被占用会替换失败)
  await dbService.close()
  eaaBridge.shutdown()

  // 4. 替换文件
  // batch160: 替换→重建这段窗口里暂停 cron 的节流写盘。教师在恢复前的操作
  // (toggle/add)会挂一个 500ms 写盘,若恰好在"文件已替换、内存未重建"之间落地,
  // 就把恢复进来的任务覆盖回旧内存(batch96 同型窗口;高负载/慢机器下偶发,
  // 全量并行跑测时表现为 cron-reload-after-restore 偶发红灯)。重建完成后
  // reloadUserTasksFromDisk 以磁盘为准重建内存,被丢弃的写盘无副作用。
  const restoresCron = targets.some(
    (t) => t.name === 'cron.user.json' || t.name === 'cron.schedule-overrides.json',
  )
  // batch264: settings.json 是同一种「先写文件、再让服务以磁盘为准重载」,之前只靠上面安全备份里顺带的
  // 那一次 flush:它之后到替换之前起的一笔写盘(旧内存)晚于替换落地,或 settings.json 替换完之后、
  // 重载之前到点的节流写盘,都会把恢复值盖回去(reloadFromDisk 只是等它落完再读盘)。同一把闸门:
  // 挂起 → 等在途落定 → 替换 → 重载 → 恢复(finally 里,中途失败也重开)。
  const restoresSettings = targets.some((t) => t.name === 'settings.json')
  suspendCronWrites()
  if (restoresSettings) settingsService.suspendWrites()
  try {
    // batch228: 闸门只拦得到"还没到点"的定时器;过了节流、已经开写的那一笔仍会落地。
    // 它若晚于替换落盘,就把恢复进来的文件盖回旧内存 —— 先等在途写盘落定,再动文件。
    if (restoresCron) {
      const { cronService } = await import('./cron-service')
      await cronService.settleWrites()
    }
    if (restoresSettings) await settingsService.flush()
    try {
      for (const t of targets) {
        await fsp.mkdir(path.dirname(t.target), { recursive: true })
        await atomicWrite(t.target, t.data)
      }
    } catch (err) {
      // batch171: 中途替换失败会留下"新旧混合"的磁盘状态,而恢复流程后续
      // (settings/cron 重建)都被跳过 —— 教师只看到一句泛化失败,不知道数据现在
      // 是什么状态、也不知道恢复前的安全备份在哪里。这里把安全备份绝对路径与
      // "需要重启"一起写进错误文案,教师/运维可直接用安全备份回退。
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(
        `恢复中途失败,数据可能处于新旧混合状态: ${reason}\n` +
          `恢复前的安全备份已保存到: ${safetyBackupPath}\n` +
          `请重启应用后,再用该备份执行恢复。`,
      )
    }

    // 5. 清理恢复目录中多余的旧 eaa-data 文件?不做——保守策略:
    //    zip 覆盖同名文件,zip 中不存在的旧文件保留(避免误删用户数据)。
    //    恢复语义是"覆盖式合并",与整目录清空相比更安全。

    // batch60: 恢复含 settings.json 时重载内存缓存 — 否则用户即使不重启,
    // 自动备份 update('backup.lastAutoAt') 的节流写盘也会用旧内存覆盖恢复值。
    if (targets.some((t) => t.name === 'settings.json')) {
      settingsService.reloadFromDisk()
    }

    // batch96: 恢复含 cron.user.json 时重载定时服务 — 否则旧内存任务在
    // 任何 toggle/add 或退出 flush 时写回覆盖恢复值,旧定时器还继续触发。
    // 惰性导入: cron-service → auto-backup-task → backup-service 存在环,
    // 静态导入会把定时链拖进每个备份调用方。失败不阻断恢复(文件已落盘,
    // 重启后自然一致),记警告供排查。
    // batch142: 仅含 cron.schedule-overrides.json 的包也要重载 — 源机器
    // 无用户任务时 cron.user.json 不存在,恢复后内存 overrides 仍是旧值,
    // 退出 flush / 任何 toggle 把旧值写回覆盖恢复文件(batch98 事故复发)。
    if (restoresCron) {
      try {
        const { cronService } = await import('./cron-service')
        await cronService.reloadUserTasksFromDisk()
      } catch (err) {
        console.warn('[Backup] cron reload after restore failed:', err)
      }
    }
  } finally {
    resumeCronWrites()
    if (restoresSettings) settingsService.resumeWrites()
  }

  return { restoredFiles: entries.length - 1, safetyBackupPath }
}

// =============================================================
// 自动备份调度
// =============================================================

let autoTimer: ReturnType<typeof setInterval> | null = null
let autoRunning = false

/** 执行一次自动备份(供调度器与测试调用) */
export async function runAutoBackupOnce(): Promise<AutoBackupInfo | null> {
  if (autoRunning) return null
  // batch74: 恢复在途跳过 — 防读到新旧混合文件产出撕裂备份/旧内存覆盖恢复设置
  if (restoring) return null
  autoRunning = true
  try {
    await fsp.mkdir(backupsDir(), { recursive: true })
    const stamp = formatTimestampFileSafe()
    const dest = path.join(backupsDir(), `auto-${stamp}.zip`)
    await createBackup(dest)
    settingsService.update('backup.lastAutoAt', Date.now())
    const keep = settingsService.getSettings().backup.keep ?? 7
    await pruneBackups(keep)
    const list = await listAutoBackups()
    return list.find((b) => b.fileName === path.basename(dest)) ?? null
  } finally {
    autoRunning = false
  }
}

/** 检查是否到期(纯函数,便于测试) */
export function isAutoBackupDue(lastAutoAt: number | undefined, intervalHours: number): boolean {
  if (!lastAutoAt || lastAutoAt <= 0) return true
  // 防呆: 负数/0 使比较恒真(每小时备份+修剪),NaN 使比较恒假(永不备份)。
  // 非法间隔回退默认 24h,而不是按脏值计算。
  const hours = Number.isFinite(intervalHours) && intervalHours > 0 ? intervalHours : 24
  return Date.now() - lastAutoAt >= hours * 3600_000
}

/** 启动自动备份调度(每小时检查一次设置) */
export function initAutoBackup(): void {
  if (autoTimer) return
  autoTimer = setInterval(() => {
    try {
      const s = settingsService.getSettings()
      if (!s.backup?.autoEnabled) return
      if (!isAutoBackupDue(s.backup.lastAutoAt, s.backup.intervalHours ?? 24)) return
      runAutoBackupOnce().catch((err) => {
        console.error('[Backup] auto backup failed:', err)
      })
    } catch (err) {
      console.error('[Backup] auto backup check failed:', err)
    }
  }, AUTO_CHECK_INTERVAL_MS)
  console.log('[Backup] auto backup scheduler started (check every hour)')
}

/** 停止自动备份调度 */
export function shutdownAutoBackup(): void {
  if (autoTimer) {
    clearInterval(autoTimer)
    autoTimer = null
  }
}
