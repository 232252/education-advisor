// =============================================================
// 隐私引擎脱敏 handler — list/add/dryrun/backup
// (密码走内存缓存/环境变量)
// =============================================================

import { randomBytes } from 'node:crypto'
import { copyFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import * as IPC from '@shared/ipc-channels'
import type { IpcMainInvokeEvent } from 'electron'
import { invalidatePrivacyGuardCache } from '../../services/agent/privacy-guard'
import { eaaBridge } from '../../services/eaa-bridge'
import { getDownloadService, isDownloadReference } from '../../services/webui/downloads'
import { normalizeCliResult } from '../../utils/cli-result'
import { validatePathSafety } from '../../utils/sanitize'
import { handleIpc, isWebUiInvokeEvent } from '../handle'
import { parsePrivacyListJson, parsePrivacyListOutput } from './list-parser'
import {
  ENTITY_TYPES,
  sanitize,
  sanitizeEntityName,
  sanitizeEnum,
  validatePassword,
} from './params'
import { privacyPasswordStateChanged } from './password-state'

/** R37-1 解锁守卫的单一文案来源(此前逐字 4 份,仅动作名不同) */
function lockedResult(action: string): { success: false; data: string } {
  return { success: false, data: `隐私引擎已锁定，请先输入密码解锁后再${action}` }
}

/** handleIpc onError 形状单一来源(此前逐字 4 份) */
const privacyOnError = (msg: string) => ({ success: false, data: msg })

function changedStateResult(): { success: false; data: string } {
  return { success: false, data: '隐私引擎状态已变化，请重试' }
}

function privacyListFailure(): { success: false; data: string } {
  return { success: false, data: '隐私映射加载失败' }
}

export function registerPrivacyMaskingHandlers(): void {
  // ----- list: 列出已注册实体（密码走 EAA_PRIVACY_PASSWORD 环境变量,内存中已缓存） -----
  // 兼容旧调用：如果渲染进程仍传密码,则更新内存中的密码；否则使用已缓存的
  // 修复: 统一用 validatePassword 校验,避免弱密码静默通过(原仅检查 length>=4)
  // R37-1 修复: lock 状态下(无密码且未传新密码)不允许 list，避免泄露实体映射
  // v3.2.9 修复: 传入新密码时,仅在 CLI 真正成功后才缓存;失败则恢复原状态
  handleIpc(
    IPC.IPC_PRIVACY_LIST,
    async (_e: IpcMainInvokeEvent, password?: string) => {
      const suppliedPassword =
        password !== undefined && password !== null ? validatePassword(password) : undefined
      if (!suppliedPassword && !eaaBridge.hasPrivacyPassword()) return lockedResult('列出实体')
      const passwordEpoch = eaaBridge.getPrivacyPasswordEpoch()
      const passwordOverride = suppliedPassword ? { privacyPassword: suppliedPassword } : {}
      // batch254:CLI 报了失败(❌ 开头)的结果先归一成失败信封,下面与渲染层都只看 success
      let result = normalizeCliResult(
        await eaaBridge.execute({
          command: 'privacy',
          args: ['list'],
          jsonOutput: true,
          ...passwordOverride,
        }),
      )
      // lock/load/init 可能在 CLI 执行期间改变密码状态；版本不一致时不返回隐私数据，也不重新缓存。
      if (privacyPasswordStateChanged(passwordEpoch, suppliedPassword)) {
        return changedStateResult()
      }
      // 兼容尚未升级的 EAA：旧二进制忽略 --output json，仍输出文本表。
      if (!result.success && result.exitCode === 0 && result.stderr?.includes('EAA_BAD_JSON')) {
        result = normalizeCliResult(
          await eaaBridge.execute({
            command: 'privacy',
            args: ['list'],
            jsonOutput: false,
            ...passwordOverride,
          }),
        )
      }
      if (privacyPasswordStateChanged(passwordEpoch, suppliedPassword)) {
        return changedStateResult()
      }
      if (!result.success) return privacyListFailure()
      const mappings =
        typeof result.data === 'string'
          ? parsePrivacyListOutput(result.data)
          : parsePrivacyListJson(result.data)
      if (suppliedPassword) {
        eaaBridge.setPrivacyPassword(suppliedPassword)
        invalidatePrivacyGuardCache()
      }
      return { ...result, data: mappings }
    },
    { onError: privacyOnError },
  )

  // ----- add: 添加隐私实体（使用内存中已缓存的密码） -----
  // R37-1 修复: lock 状态下不允许 add
  // R74-1 修复: try-catch 兜底, 把 sanitize/sanitizeEnum 抛错转结构化错误
  // (避免 IPC 层抛异常)
  handleIpc(
    IPC.IPC_PRIVACY_ADD,
    async (_e: IpcMainInvokeEvent, entityType: string, text: string) => {
      if (!eaaBridge.hasPrivacyPassword()) return lockedResult('添加实体')
      const safeType = sanitizeEnum(entityType, ENTITY_TYPES, 'entityType')
      const safeText = sanitizeEntityName(text)
      const passwordEpoch = eaaBridge.getPrivacyPasswordEpoch()
      const result = normalizeCliResult(
        await eaaBridge.execute({
          command: 'privacy',
          args: ['add', '--entity', safeType, '--text', safeText],
        }),
      )
      if (privacyPasswordStateChanged(passwordEpoch)) return changedStateResult()
      // 别名表已变 — 脱敏守卫的映射缓存作废
      if (result.success) invalidatePrivacyGuardCache()
      return result
    },
    { onError: privacyOnError },
  )

  // ----- dry-run: 预览脱敏效果（使用内存中已缓存的密码） -----
  // R37-1 修复: lock 状态下不允许 dry-run
  // R41-1 修复: try-catch 兜底，转结构化错误
  handleIpc(
    IPC.IPC_PRIVACY_DRYRUN,
    async (_e: IpcMainInvokeEvent, text: string) => {
      if (!eaaBridge.hasPrivacyPassword()) return lockedResult('预览')
      const safeText = sanitize(text, 'text')
      const passwordEpoch = eaaBridge.getPrivacyPasswordEpoch()
      const result = normalizeCliResult(
        await eaaBridge.execute({ command: 'privacy', args: ['dry-run', safeText] }),
      )
      if (privacyPasswordStateChanged(passwordEpoch)) return changedStateResult()
      if (!result.success) return { success: false, data: '隐私预览失败' }
      return result
    },
    { onError: privacyOnError },
  )

  // ----- backup: 备份隐私库（使用内存中已缓存的密码） -----
  // R37-1 修复: lock 状态下不允许 backup，避免泄露隐私库内容
  // R75 修复: try-catch 兜底, 把 sanitize/path 校验抛错转结构化错误
  // (与 add/anonymize/filter 等处理器的错误处理风格一致)
  handleIpc(
    IPC.IPC_PRIVACY_BACKUP,
    async (e: IpcMainInvokeEvent, destPath?: string) => {
      if (!eaaBridge.hasPrivacyPassword()) return lockedResult('备份')
      if (isWebUiInvokeEvent(e)) {
        const ownerClientId = (e as { clientId?: unknown }).clientId
        if (typeof ownerClientId !== 'string' || !ownerClientId) {
          return { success: false, error: 'WebUI clientId required' }
        }
        if (destPath !== undefined && !isDownloadReference(destPath)) {
          return { success: false, error: 'WebUI privacy backup requires a download reference' }
        }
        const downloads = getDownloadService()
        let reference = destPath ?? ''
        const passwordEpoch = eaaBridge.getPrivacyPasswordEpoch()
        try {
          if (!reference) {
            const created = await downloads.create({
              filename: 'privacy-backup.json',
              ownerClientId,
              autoReady: false,
            })
            reference = created.reference
          }
          downloads.requireFinalize(reference, ownerClientId)
          const destination = downloads.resolveDestination(reference, ownerClientId)
          const result = normalizeCliResult(
            await eaaBridge.execute({ command: 'privacy', args: ['backup', destination] }),
          )
          if (eaaBridge.getPrivacyPasswordEpoch() !== passwordEpoch) {
            downloads.cancel(reference, ownerClientId)
            return changedStateResult()
          }
          if (!result.success) {
            downloads.cancel(reference, ownerClientId)
            return { success: false, error: '隐私备份失败' }
          }
          const download = await downloads.finalize(
            reference,
            ownerClientId,
            () => !privacyPasswordStateChanged(passwordEpoch),
          )
          return { success: true, download }
        } catch {
          downloads.cancel(reference, ownerClientId)
          return privacyPasswordStateChanged(passwordEpoch)
            ? changedStateResult()
            : { success: false, error: '隐私备份失败' }
        }
      }
      const safePath = sanitize(destPath, 'destPath', 1024)
      // NUL/遍历统一守卫: 防止备份文件写入系统目录
      const pathErr = validatePathSafety(safePath, { field: 'destPath' })
      if (pathErr) return { success: false, data: pathErr }
      const passwordEpoch = eaaBridge.getPrivacyPasswordEpoch()
      const destinationPath = path.isAbsolute(safePath)
        ? safePath
        : path.resolve(eaaBridge.getDataDir(), safePath)
      const tempPath = path.join(
        path.dirname(destinationPath),
        `.${path.basename(destinationPath)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`,
      )
      try {
        const result = normalizeCliResult(
          await eaaBridge.execute({ command: 'privacy', args: ['backup', tempPath] }),
        )
        if (privacyPasswordStateChanged(passwordEpoch)) {
          rmSync(tempPath, { force: true })
          return changedStateResult()
        }
        if (!result.success) {
          rmSync(tempPath, { force: true })
          return result
        }
        try {
          copyFileSync(tempPath, destinationPath)
        } finally {
          rmSync(tempPath, { force: true })
        }
        return {
          ...result,
          data:
            typeof result.data === 'string'
              ? result.data.split(tempPath).join(safePath)
              : result.data,
          stderr:
            typeof result.stderr === 'string'
              ? result.stderr.split(tempPath).join(safePath)
              : result.stderr,
        }
      } catch (error) {
        rmSync(tempPath, { force: true })
        throw error
      }
    },
    { onError: privacyOnError },
  )
}
