// =============================================================
// 设置持久化 — 节流写盘 / 原子写入 / flush
//
// 修复:
//   P1-26: save() 改为异步写盘
//   A6: 通过单个 fd 写入 + fsync 确保数据落盘后再 rename
//   M17b: 原子写序列收敛到 utils/atomic-write(与 keystore-service 共享)
// =============================================================

import type { UnifiedSettings } from '@shared/types'
import { atomicWrite } from '../../utils/atomic-write'
import { errText } from '../../utils/err-text'

/** 持久化状态(节流定时器/写入标志/最近错误) */
export interface PersistenceState {
  /** settings.json 路径 */
  settingsPath: string
  /** 待写入的 setTimeout id（用于节流） */
  saveTimer: NodeJS.Timeout | null
  /** 是否有未完成的写入 */
  writing: boolean
  /** 已有写入进行中时标记需要再次写盘 */
  needsResave: boolean
  /** 上次错误信息 */
  lastError: string | null
  /**
   * 外部整体替换 settings.json 期间的闸门深度（batch264；> 0 时不再起写盘，立即与节流都丢弃）。
   * 备份恢复的顺序：挂起 → flush 等在途落定 → 替换文件 → 以磁盘为准重载 → 恢复。
   * 与 cron/write-gate 同一把规矩：替换期间落地的写盘内容是恢复前的旧内存，会把恢复值盖回去。
   */
  suspendDepth: number
}

/**
 * 节流保存：300ms 内的多次 update 合并为一次写入
 * 立即保存可用 saveNow()（fire-and-forget）
 */
export function scheduleSave(
  state: PersistenceState,
  getSettings: () => UnifiedSettings,
  immediate = false,
): void {
  if (state.saveTimer) {
    clearTimeout(state.saveTimer)
    state.saveTimer = null
  }
  // 闸门关着：这次写盘丢弃 —— 调用方随后会以磁盘为准重建内存（见 suspendDepth）
  if (state.suspendDepth > 0) return
  if (immediate) {
    void saveNow(state, getSettings)
  } else {
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null
      // 定时器挂上之后才挂起的：到点时闸门关着，同样丢弃（没人 flush 也不会落进替换窗口）
      if (state.suspendDepth > 0) return
      void saveNow(state, getSettings)
    }, 300)
  }
}

/** 异步写盘，不阻塞主进程（P1-26） */
export async function saveNow(
  state: PersistenceState,
  getSettings: () => UnifiedSettings,
): Promise<void> {
  if (state.writing) {
    // 已有写入进行中,标记需要再次写盘;当前 write 完成后会在 do-while 里重写最新状态
    state.needsResave = true
    return
  }
  state.writing = true
  try {
    do {
      state.needsResave = false
      const json = JSON.stringify(getSettings(), null, 2)
      // M17b 收敛: 原子写入(fd+fsync+rename,带 EPERM/EACCES/EBUSY 重试)
      // 统一走 utils/atomic-write,与 keystore-service 共享同一实现
      // (A6 语义保留: fsync 确保数据落盘后再 rename,防 Windows 文件缓存
      //  在 SIGKILL/断电时丢失刚 rename 的设置)
      await atomicWrite(state.settingsPath, json)
      state.lastError = null
    } while (state.needsResave)
  } catch (err) {
    const msg = errText(err)
    state.lastError = `Failed to save settings: ${msg}`
    console.error('[Settings] Save failed:', msg)
  } finally {
    state.writing = false
  }
}

/** 等待所有待写入完成（graceful shutdown） */
export async function flush(
  state: PersistenceState,
  getSettings: () => UnifiedSettings,
): Promise<void> {
  if (state.saveTimer) {
    clearTimeout(state.saveTimer)
    state.saveTimer = null
    await saveNow(state, getSettings)
  }
  while (state.writing) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
