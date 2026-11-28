// =============================================================
// grading/storage-layout — 批改存储布局与落盘名安全(纯函数)
//
// 从 grading-service.ts 抽出(batch151)。抽出的理由:
//   1. 「文件放哪、名字合不合法」是独立的纯逻辑,原实现和任务状态机混在一起,
//      想验证路径安全(路径穿越/控制字符/超长名)得起整套 service 存储;
//   2. 落盘名安全判定此前是 paperFilePath 里内联的三条 includes,
//      与 importPapers 的清洗、task-guards.safeStoredName 各有一套口径;
//      现由 isSafeStoredName 单点定义,配合 safeStoredName(生成侧清洗)使用:
//      生成侧清洗 → 落盘/读取侧校验,两侧同一套字面规则;
//   3. 预览 MIME 推导与 task-guards.mimeFromExt 重复,统一复用后者。
//
// 本模块只做"纯路径拼接 + 字面校验",不读不写文件系统;
// 目录创建/写入仍由 service 负责(便于测试与错误处理集中)。
// =============================================================

import path from 'node:path'
import { mimeFromExt } from './task-guards'

/** 批改存储目录布局(<appData>/grading/...) */
export interface GradingStoragePaths {
  /** <appData>/grading */
  baseDir: string
  /** <appData>/grading/tasks —— 每任务一个 <taskId>.json */
  tasksDir: string
  /** <appData>/grading/files —— 每任务一个 <taskId>/ 目录(扫描件) */
  filesDir: string
}

export function createGradingStoragePaths(baseDir: string): GradingStoragePaths {
  return {
    baseDir,
    tasksDir: path.join(baseDir, 'tasks'),
    filesDir: path.join(baseDir, 'files'),
  }
}

/** 任务 JSON 路径(tasksDir 配置异常时也保留原样,交由上层报错) */
export function taskJsonPath(paths: GradingStoragePaths, taskId: string): string {
  return path.join(paths.tasksDir, `${taskId}.json`)
}

/** 任务扫描件目录(filesDir/<taskId>) */
export function taskFilesDir(paths: GradingStoragePaths, taskId: string): string {
  return path.join(paths.filesDir, taskId)
}

/** 母版(套打底版)目录(filesDir/<taskId>/template) */
export function taskTemplateDir(paths: GradingStoragePaths, taskId: string): string {
  return path.join(taskFilesDir(paths, taskId), 'template')
}

/** 单份扫描件路径。调用方须先确保 storedName 通过 isSafeStoredName。 */
export function paperFilePath(
  paths: GradingStoragePaths,
  taskId: string,
  storedName: string,
): string {
  return path.join(taskFilesDir(paths, taskId), storedName)
}

/**
 * 落盘名字面安全判定(落盘/读取前的最后一道闸):
 * - 非空、长度 ≤ 200(生成侧 safeStoredName 已按码点截到 120,这里放宽给手工导入)
 * - 不含路径分隔符 `/` `\`
 * - 不含路径穿越序列 `..`
 * - 不含控制字符(NUL/换行/制表符会让文件系统行为不可预期)
 *
 * 注意:这不负责"清洗",只负责"拒绝";清洗用 task-guards.safeStoredName。
 */
export function isSafeStoredName(storedName: unknown): storedName is string {
  if (typeof storedName !== 'string') return false
  if (storedName.trim().length === 0) return false
  if (storedName.length > 200) return false
  if (storedName.includes('/') || storedName.includes('\\')) return false
  if (storedName.includes('..')) return false
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control-char guard
  if (/[\x00-\x1F\x7F]/.test(storedName)) return false
  return true
}

/**
 * 扫描件预览 MIME:按扩展名走统一映射(task-guards.mimeFromExt),
 * 不让未知扩展名拼出 `image/xyz` 这种非法 MIME 糊给渲染端。
 */
export function paperMimeFromName(storedName: string): string {
  const ext = path.extname(storedName).toLowerCase()
  return mimeFromExt(ext)
}
