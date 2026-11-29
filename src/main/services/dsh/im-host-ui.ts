// =============================================================
// 连接中心宿主:停用官方界面行的 cordis patch(batch222)
//
// 为什么必须有它:打包时官方界面包(@deepseek-ai/dsh-client-ui-*)按模式只留 IM 面板
// 真正用到的「宿主例外」(scripts/lib/install-layout.mjs,DSH_CORE_RUNTIME.md §3.2)。
// 归档里没有的包,web profile 里对应的行还在 —— 不停掉,浏览器会去加载不存在的模块;
// 浏览器那一半落在这些包里的宿主行(dsh-message-quotes → ui-chat)也一样。
// 要停的行 id 在打包时从 web profile 的 patch 文件里取,记在运行时清单的 uiRowsDisabled,
// 这里只负责:读清单(坏清单当没有)→ 拼行 → 落盘。
//
// 为什么 disabled 行有效:与 hardening.ts 同一个机制(patch 层顺序「bundle → profile 自身 →
// --patch」,同 id 后写覆盖;目标行不存在只是一条 Loader 警告)。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { atomicWriteSync } from '../../utils/atomic-write'
import type { EaaCordisPatchRow } from './hardening'

export const EAA_HOST_UI_PATCH_FILE = 'eaa-host-ui-off.cordis.patch.yml'

/** 运行时清单里打包时记下的那一列;清单可能来自旧版本的安装包(没有这个字段)或已损坏。 */
function uiRowsOf(raw: unknown): string[] {
  const rows = (raw as { uiRowsDisabled?: unknown } | null)?.uiRowsDisabled
  if (!Array.isArray(rows)) return []
  return rows.filter((row): row is string => typeof row === 'string' && row.trim().length > 0)
}

/** 读运行时清单里的 uiRowsDisabled。没有路径、文件不在、不是 JSON、没有这个字段 → 当没有。 */
export function readUiRowsDisabled(manifestPath: string | undefined): string[] {
  if (!manifestPath) return []
  try {
    return uiRowsOf(JSON.parse(readFileSync(manifestPath, 'utf8')))
  } catch {
    return []
  }
}

export function eaaHostUiPatchRows(rows: readonly string[]): EaaCordisPatchRow[] {
  return rows.map((id): EaaCordisPatchRow => ({ id, disabled: true }))
}

export function buildEaaHostUiPatch(rows: readonly string[]): string {
  return stringify(eaaHostUiPatchRows(rows), { lineWidth: 0 })
}

/**
 * 落盘并返回路径;没有要停的行就不建文件、返回 null。
 * 同步写、内容一致时不重写:与 hardening / welcome-notice 两份补丁同一个做法。
 */
export function ensureEaaHostUiPatch(patchDir: string, rows: readonly string[]): string | null {
  if (rows.length === 0) return null
  const patchPath = join(patchDir, EAA_HOST_UI_PATCH_FILE)
  const text = buildEaaHostUiPatch(rows)
  let current: string | null = null
  try {
    current = readFileSync(patchPath, 'utf8')
  } catch {
    current = null
  }
  if (current !== text) atomicWriteSync(patchPath, text, 'utf8')
  return patchPath
}
