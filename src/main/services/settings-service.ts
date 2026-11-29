// =============================================================
// Settings Service -- 统一设置管理 入口
// 技术方向：合并 Pi settings.json + EAA config 为统一 JSON
//
// 实现已按职责拆分至 settings/ 目录:
//   - defaults.ts     默认设置常量
//   - merge.ts        读写合并(深度合并 + 加载)
//   - validation.ts   schema 校验(dotPath/类型/深度防御)
//   - persistence.ts  持久化(节流写盘/原子写入/flush)
//
// 本文件保留 SettingsService 类入口与单例导出,公共方法签名不变。
// 修复：
//   P1-24: constructor 中 dataDir 改完调 save()，持久化默认值
//   P1-25: update() 校验 dotPath 格式和路径可达性
//   P1-26: save() 改为异步写盘
//   P1-27: 防御性处理中间节点为 undefined 的情况
// =============================================================

import path from 'node:path'
import type { UnifiedSettings } from '@shared/types'
import { app } from 'electron'
import { DEFAULT_SETTINGS } from './settings/defaults'
import { loadOrDefaultSync } from './settings/merge'
import {
  backupSettingsForMigration,
  migrateFeishuChannelSettings,
} from './settings/migrate-channels'
import {
  flush as flushPersistence,
  type PersistenceState,
  saveNow as saveNowPersistence,
  scheduleSave as scheduleSavePersistence,
} from './settings/persistence'
import { isDangerousKey, validateUpdate } from './settings/validation'

class SettingsService {
  private settingsPath: string
  private settings: UnifiedSettings
  private persistence: PersistenceState

  constructor() {
    // 生产环境 userData 永不为空;为空说明 electron 的 mock / 运行环境不对,直接点名。
    // 此前这里兜底到 <系统临时目录>/ea-settings-fallback-userdata —— 一个公共位置的固定名目录,
    // 并行跑的测试文件共用同一份 settings.json。全量实测没有任何测试依赖这个兜底(batch227),
    // 所以不再兜:测试里用 tests/main/helpers 的 electronMock() 给出本文件专属的 userData。
    const userData = app.getPath('userData')
    if (!userData) {
      throw new Error(
        "[settings] app.getPath('userData') 为空:设置无处落盘。生产环境不应出现;" +
          '测试里用 tests/main/helpers 的 electronMock() 给出本文件专属的 userData',
      )
    }
    this.settingsPath = path.join(userData, 'settings.json')
    this.settings = loadOrDefaultSync(this.settingsPath)
    this.persistence = {
      settingsPath: this.settingsPath,
      saveTimer: null,
      writing: false,
      needsResave: false,
      lastError: null,
      suspendDepth: 0,
    }

    // M4: feishu.* → channels.feishu.* 一次性迁移(幂等;变更前自动备份)
    try {
      if (migrateFeishuChannelSettings(this.settings)) {
        backupSettingsForMigration(this.settingsPath)
        void saveNowPersistence(this.persistence, () => this.settings)
      }
    } catch (err) {
      console.warn('[SettingsService] channels migration failed (non-blocking):', err)
    }

    // 初始化时设置默认数据目录（P1-24：调 saveNow 持久化）
    if (!this.settings.general.dataDir) {
      this.settings.general.dataDir = path.join(app.getPath('userData'), 'eaa-data')
      void saveNowPersistence(this.persistence, () => this.settings)
    }
  }

  getSettings(): UnifiedSettings {
    // 深拷贝:防止外部修改嵌套对象污染内部状态
    return structuredClone(this.settings)
  }

  /**
   * 直接设置 customModels（绕过 dotPath 校验，因为 provider ID 是动态的）
   */
  setCustomModels(providerId: string, models: Array<Record<string, unknown>>): void {
    // RISK 修复: 校验 models 是数组
    if (!Array.isArray(models)) {
      throw new Error(`models must be an array, got ${typeof models}`)
    }
    // batch101: 动态键危险键守卫 — 本方法绕过 dotPath 校验,
    // '__proto__' 直写会替换 customModels 原型损坏设置结构(与 update 同口径)。
    if (typeof providerId !== 'string' || providerId.length === 0 || isDangerousKey(providerId)) {
      throw new Error(`Invalid providerId '${providerId}' (empty or dangerous key)`)
    }
    if (!this.settings.models.customModels) {
      this.settings.models.customModels = {}
    }
    this.settings.models.customModels[providerId] =
      models as (typeof this.settings.models.customModels)[string]
    scheduleSavePersistence(this.persistence, () => this.settings)
  }

  /**
   * 点路径更新: 'models.defaultProvider' -> value
   * - 校验 dotPath 非空、所有段非空
   * - 校验路径在 DEFAULT_SETTINGS 中存在（防 typo）
   * - 防御性处理中间节点为 undefined
   */
  update(dotPath: string, value: unknown): void {
    validateUpdate(dotPath, value)

    const keys = dotPath.split('.')

    // 防御性遍历：中间节点为 undefined 时跳过（P1-27）
    let obj: Record<string, unknown> = this.settings as unknown as Record<string, unknown>
    for (let i = 0; i < keys.length - 1; i++) {
      const next = obj[keys[i]]
      if (next === null || typeof next !== 'object' || Array.isArray(next)) {
        // 中间节点已损坏（不应发生，因为 deepMerge 保证了结构）
        // 但仍要防越界
        throw new Error(
          `Cannot traverse dotPath '${dotPath}': parent is not an object at '${keys[i]}'`,
        )
      }
      obj = next as Record<string, unknown>
    }
    const lastKey = keys[keys.length - 1]
    obj[lastKey] = value
    scheduleSavePersistence(this.persistence, () => this.settings)
  }

  /** 恢复默认设置 */
  reset(): void {
    this.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as UnifiedSettings
    scheduleSavePersistence(this.persistence, () => this.settings, true)
  }

  /** 等待所有待写入完成（graceful shutdown） */
  async flush(): Promise<void> {
    return flushPersistence(this.persistence, () => this.settings)
  }

  /**
   * batch264: 外部要整体替换 settings.json（备份恢复）时先挂起写盘，可嵌套、按深度计数。
   * 挂起之后不再起写盘（update / reset 照样改内存，只是不落盘）；挂起前挂上的、已在途的那一笔
   * 由调用方 flush() 落定。恢复流程：suspendWrites → flush → 替换文件 → reloadFromDisk → resumeWrites
   * （放在 finally 里，中途失败也重开）。与 cron/write-gate 同一把规矩 —— 替换期间落地的写盘内容是
   * 恢复前的旧内存，落地就把恢复值盖回去。
   */
  suspendWrites(): void {
    this.persistence.suspendDepth += 1
  }

  /** 与 suspendWrites 成对调用 */
  resumeWrites(): void {
    this.persistence.suspendDepth = Math.max(0, this.persistence.suspendDepth - 1)
  }

  /**
   * batch60: 从磁盘重载(备份恢复后调用)。
   * 恢复把 settings.json 写盘但内存缓存不更新 — 此后任何 update()
   * (如自动备份记 lastAutoAt)节流写盘都会用旧内存整体覆盖恢复值。
   * 丢弃挂起的节流写盘(内容=恢复前旧内存),重读磁盘;若此时还有在途写入,等它落完再读一次。
   * 注意后半句只保证内存与磁盘一致,保不住刚恢复的文件 —— 在途那一笔若晚于替换落地,读到的就是旧值。
   * 所以恢复流程先挂起写盘、等在途落定再替换(batch264,见 suspendWrites);这里的等待是给别的调用方兜底。
   */
  reloadFromDisk(): void {
    if (this.persistence.saveTimer) {
      clearTimeout(this.persistence.saveTimer)
      this.persistence.saveTimer = null
    }
    this.persistence.needsResave = false
    this.settings = loadOrDefaultSync(this.settingsPath)
    if (this.persistence.writing) {
      const state = this.persistence
      void (async () => {
        while (state.writing) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        this.settings = loadOrDefaultSync(this.settingsPath)
      })()
    }
  }

  /** 获取最近一次错误信息 */
  getLastError(): string | null {
    return this.persistence.lastError
  }
}

export const settingsService = new SettingsService()
