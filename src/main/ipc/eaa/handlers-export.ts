// =============================================================
// EAA 导出/导入域 IPC 处理器
// export / import / export-formats / dashboard
// 从 eaa-handlers.ts 抽出,handler 体逐行对照搬迁
// 失败骨架统一走 handleIpc + eaaReject(日志格式/信封形状与原 eaaFailure 逐字一致)
// =============================================================

import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import * as IPC from '@shared/ipc-channels'
import { eaaBridge } from '../../services/eaa-bridge'
import { resolveAppDataDir } from '../../services/paths'
import { getDownloadService, isDownloadReference } from '../../services/webui/downloads'
import { isOpaqueFileId, resolveUploadedFile } from '../../services/webui/file-plane'
import { createZip } from '../../utils/zip'
import { getWebUploadsDir, handleIpc, isWebUiInvokeEvent } from '../handle'
import { eaaReject } from './failures'
import { buildDashboardArgs, buildExportFileArgs, buildImportArgs } from './params'

interface ExportHandlersContext {
  /** 写操作完成后清空缓存(由 eaa-handlers.ts 提供,import 导入学生后需失效) */
  invalidateStudentsCache: () => void
}

function webOwner(event: unknown): string {
  const clientId = (event as { clientId?: unknown } | null)?.clientId
  return typeof clientId === 'string' ? clientId : ''
}

async function resolveWebImportPath(event: unknown, filePath: string): Promise<string> {
  const ownerClientId = webOwner(event)
  if (!isOpaqueFileId(filePath)) throw new Error('WebUI import requires an opaque fileId')
  const file = await resolveUploadedFile(filePath, {
    ownerClientId,
    uploadsDir: getWebUploadsDir(event),
  })
  return file.path
}

async function collectDashboardEntries(
  root: string,
): Promise<Array<{ name: string; data: Buffer }>> {
  const entries: Array<{ name: string; data: Buffer }> = []
  const walk = async (dir: string, prefix = ''): Promise<void> => {
    for (const item of await fsp.readdir(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, item.name)
      const name = prefix ? `${prefix}/${item.name}` : item.name
      if (item.isDirectory()) await walk(absolute, name)
      else if (item.isFile()) entries.push({ name, data: await fsp.readFile(absolute) })
    }
  }
  await walk(root)
  return entries
}

export function registerExportHandlers({ invalidateStudentsCache }: ExportHandlersContext): void {
  // ----- export: 导出排名 -----
  // 注意: export 不产生 JSON 输出
  handleIpc(
    IPC.IPC_EAA_EXPORT,
    async (e, format: string, outputFile?: string) => {
      // 动态从 EAA 获取支持的格式,避免硬编码与 Rust 源码不同步
      const allowedFormats = new Set(await eaaBridge.getSupportedExportFormats())
      if (!allowedFormats.has(format)) {
        return {
          success: false,
          error: `format must be one of: ${[...allowedFormats].join(', ')}`,
          stderr: `format must be one of: ${[...allowedFormats].join(', ')}`,
          exitCode: -1,
        }
      }
      if (isWebUiInvokeEvent(e)) {
        const ownerClientId = webOwner(e)
        if (!ownerClientId) throw new Error('WebUI clientId required')
        const downloads = getDownloadService()
        const ext = format === 'markdown' ? 'md' : format
        let reference = isDownloadReference(outputFile) ? outputFile : ''
        try {
          if (!reference) {
            const created = await downloads.create({ filename: `ranking.${ext}`, ownerClientId })
            reference = created.reference
          }
          const destination = downloads.resolveDestination(reference, ownerClientId)
          const built = buildExportFileArgs(destination)
          if (!built.ok) {
            return { success: false, error: 'EAA 导出参数无效', exitCode: -1 }
          }
          const result = await eaaBridge.execute({
            command: 'export',
            args: ['--format', format, ...built.args],
          })
          if (!result.success) {
            downloads.cancel(reference, ownerClientId)
            return { success: false, error: 'EAA 导出失败', exitCode: result.exitCode }
          }
          const download = await downloads.finalize(reference, ownerClientId)
          return { success: true, download }
        } catch (err) {
          if (reference) downloads.cancel(reference, ownerClientId)
          console.error('[EAA] Web export failed:', err)
          return { success: false, error: 'EAA 导出失败' }
        }
      }
      const built = buildExportFileArgs(outputFile)
      if (!built.ok) {
        return { success: false, error: built.error, stderr: built.error, exitCode: -1 }
      }
      const args = ['--format', format, ...built.args]
      return await eaaBridge.execute({ command: 'export', args })
    },
    { onError: eaaReject, timer: 'eaa:export' },
  )

  // ----- import: 批量导入学生 -----
  // 注意: 不产生 JSON 输出
  handleIpc(
    IPC.IPC_EAA_IMPORT,
    async (e, filePath: string) => {
      const resolvedPath = isWebUiInvokeEvent(e)
        ? await resolveWebImportPath(e, filePath)
        : filePath
      const built = buildImportArgs(resolvedPath)
      if (!built.ok) {
        return { success: false, error: built.error, stderr: built.error, exitCode: -1 }
      }
      // M8 修复: import 大文件(几百学生×事件)在慢盘上可能超默认 30s,给专属 120s 超时
      const result = await eaaBridge.execute({
        command: 'import',
        args: built.args,
        timeout: 120_000,
      })
      invalidateStudentsCache()
      return result
    },
    { onError: eaaReject, timer: 'eaa:import' },
  )

  // ----- dashboard: 生成静态 HTML 仪表盘（60s 超时） -----
  handleIpc(
    IPC.IPC_EAA_DASHBOARD,
    async (e, outputDir?: string) => {
      if (isWebUiInvokeEvent(e)) {
        const ownerClientId = webOwner(e)
        if (!ownerClientId) throw new Error('WebUI clientId required')
        let workDir = ''
        const downloads = getDownloadService()
        let created: Awaited<ReturnType<typeof downloads.create>> | undefined
        try {
          workDir = path.join(resolveAppDataDir(), 'webui-downloads', `dashboard-${randomUUID()}`)
          await fsp.mkdir(workDir, { recursive: true, mode: 0o700 })
          const built = buildDashboardArgs(workDir)
          if (!built.ok) {
            return { success: false, error: 'EAA 仪表盘参数无效', exitCode: -1 }
          }
          const result = await eaaBridge.execute({
            command: 'dashboard',
            args: built.args,
            timeout: 60_000,
          })
          if (!result.success) {
            return { success: false, error: 'EAA 仪表盘生成失败', exitCode: result.exitCode }
          }
          const entries = await collectDashboardEntries(workDir)
          if (entries.length === 0) throw new Error('dashboard produced no files')
          created = await downloads.create({ filename: 'dashboard.zip', ownerClientId })
          await fsp.writeFile(
            downloads.resolveDestination(created.reference, ownerClientId),
            createZip(entries),
          )
          const download = await downloads.finalize(created.reference, ownerClientId)
          return { success: true, download }
        } catch (err) {
          if (created) downloads.cancel(created.reference, ownerClientId)
          console.error('[EAA] Web dashboard failed:', err)
          return { success: false, error: 'EAA 仪表盘生成失败' }
        } finally {
          if (workDir) await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {})
        }
      }
      const built = buildDashboardArgs(outputDir)
      if (!built.ok) {
        return { success: false, error: built.error, stderr: built.error, exitCode: -1 }
      }
      return await eaaBridge.execute({ command: 'dashboard', args: built.args, timeout: 60_000 })
    },
    { onError: eaaReject, timer: 'eaa:dashboard' },
  )

  // ----- export-formats: 动态从 EAA CLI 获取支持的导出格式 -----
  // 优先调用 eaaBridge.getSupportedExportFormats() 动态探测（运行 `eaa export --help`），
  // 探测失败或二进制不可用时降级到静态 SUPPORTED_EXPORT_FORMATS。
  // 这样 EAA 升级新增格式时前端无需改动即可自动适配。
  // 失败契约特殊: 返回 [] 而非失败信封(onError 覆盖),日志仍由 handleIpc 统一打。
  handleIpc(
    IPC.IPC_EAA_EXPORT_FORMATS,
    async () => {
      return await eaaBridge.getSupportedExportFormats()
    },
    {
      onError: () => [],
    },
  )
}
