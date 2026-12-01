// =============================================================
// 报告服务(R2-12) — data_archive/agent_outputs 产物的统一读写
// 产物由 agent(weekly-reporter/counselor/risk-alert 等)经 write_file
// 相对路径写入;本服务是消费侧(报告中心页)。
// dev 落点=项目根/data_archive/agent_outputs(与 agent 工具 cwd 一致),
// 打包落点=userData/data_archive/agent_outputs(接 R2-17 后与写侧统一)。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import type { ReportEntry, ReportListResult, ReportReadResult } from '@shared/types/reports'
import { errText } from '../utils/err-text'
import { resolveAgentOutputsDir } from './paths'

const MAX_READ_BYTES = 5 * 1024 * 1024 // 5MB 上限,防超大文件拖垮渲染层

/** 报告产物扩展名白名单 — listReports 与 readReport 共用单一来源(batch117) */
const REPORT_EXTS = ['.md', '.json', '.txt']

/**
 * 产物目录解析 — batch61 委托 paths.resolveAgentOutputsDir(唯一来源)。
 * 原独立判定 __dirname 上两级在 vitest/打包变换下与写侧错位,
 * 写读两侧必须同源(见 paths.ts 注释)。
 */
export function getAgentOutputsDir(): string {
  return resolveAgentOutputsDir()
}

/** 列出全部产物(按修改时间倒序) */
export function listReports(): ReportListResult {
  const dir = getAgentOutputsDir()
  let entries: fs.Dirent[]
  try {
    if (!fs.existsSync(dir)) {
      return { success: true, entries: [] }
    }
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    const msg = errText(err)
    return { success: false, entries: [], error: msg }
  }

  const reports: ReportEntry[] = []
  for (const e of entries) {
    if (!e.isFile()) continue
    const ext = path.extname(e.name).toLowerCase()
    if (!REPORT_EXTS.includes(ext)) continue
    try {
      const st = fs.statSync(path.join(dir, e.name))
      reports.push({ name: e.name, size: st.size, mtimeMs: st.mtimeMs, ext })
    } catch {
      // 单个文件 stat 失败跳过
    }
  }
  reports.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return { success: true, entries: reports }
}

/** 解析报告产物真实路径；读取与下载共用文件名、扩展名、目录和符号链接边界。 */
export function resolveReportPath(fileName: string): string {
  // batch102: 去掉 '..' 子串误拒 — 'a..b.md' 是合法文件名且 listReports
  // 会列出,原判定致列表可见点击必报非法。穿越由分隔符拒绝+下方解析后
  // 目录边界双重守卫兜底('..' 单段解析到父目录被边界拦截)。
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('\0')) {
    throw new Error('非法文件名')
  }
  // batch117: 与 listReports 同口径 — 原不查扩展名,目录内 agent 误写的
  // .bin/无扩展名文件可经 IPC 读出,绕过列表白名单。
  if (!REPORT_EXTS.includes(path.extname(fileName).toLowerCase())) {
    throw new Error('不支持的报告类型')
  }
  const dir = getAgentOutputsDir()
  const resolved = path.resolve(dir, fileName)
  if (!resolved.startsWith(path.resolve(dir) + path.sep)) {
    throw new Error('路径越界')
  }
  const realDir = fs.realpathSync(dir)
  const realPath = fs.realpathSync(resolved)
  if (!realPath.startsWith(realDir + path.sep)) {
    throw new Error('路径越界')
  }
  const st = fs.statSync(realPath)
  if (!st.isFile()) throw new Error('不是文件')
  return realPath
}

/** 读取单个产物(文件名必须落在产物目录内,防路径穿越) */
export function readReport(fileName: string): ReportReadResult {
  try {
    const resolved = resolveReportPath(fileName)
    const st = fs.statSync(resolved)
    if (st.size > MAX_READ_BYTES) {
      return { success: false, error: `文件超过 ${MAX_READ_BYTES / 1024 / 1024}MB,请在应用外查看` }
    }
    return { success: true, content: fs.readFileSync(resolved, 'utf-8') }
  } catch (err) {
    return { success: false, error: errText(err) }
  }
}
