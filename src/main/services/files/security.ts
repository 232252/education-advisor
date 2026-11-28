// =============================================================
// File Tools — 路径安全校验与大小限制
// 从 file-tools.ts 拆分(纯重构,逻辑逐字搬移)
// =============================================================

import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { resolveAgentOutputsDir, resolveAppDataDir } from '../paths'

// =============================================================
// 安全限制
// =============================================================

/** 最大文件大小：5 MB（防止读取超大文件撑爆上下文） */
const MAX_FILE_SIZE = 5 * 1024 * 1024

/** 最大 Excel 行数：5000 行 */
export const MAX_EXCEL_ROWS = 5000

/** 检查文件大小 */
export async function checkFileSize(filePath: string): Promise<void> {
  let stat: fs.Stats
  try {
    stat = await fsp.stat(filePath)
  } catch (err) {
    throw new Error(`获取文件大小失败: ${filePath} - ${(err as Error).message}`)
  }
  if (stat.size > MAX_FILE_SIZE) {
    throw new Error(
      `文件过大: ${(stat.size / 1024 / 1024).toFixed(1)} MB，上限 ${MAX_FILE_SIZE / 1024 / 1024} MB`,
    )
  }
}

/**
 * 校验文件路径安全性，防止路径遍历（path traversal）攻击
 * 拒绝包含 ".." 路径段的输入；调用方应在 path.resolve 之前对原始入参调用本函数
 * @param filePath 待校验的原始路径（来自外部参数）
 */
export function validateFilePath(filePath: string): void {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new Error('路径不能为空')
  }
  // 按 / 和 \ 分割路径，检查是否包含 ".." 段
  const segments = filePath.split(/[\\/]/)
  if (segments.includes('..')) {
    throw new Error(`路径不安全，包含 ".." 段（疑似 path traversal 攻击）: ${filePath}`)
  }
}

/** 判断 target 是否位于 dir 之下(含相等) */
function isWithin(dir: string, target: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(target))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * batch195: 写入路径防呆 —— 拒绝覆盖「应用自己管理的文件」。
 *
 * 背景:write_file / write_csv / write_excel 是模型可调工具,路径来自模型/教师
 * 自然语言。`validateFilePath` 只挡 `..`,因此模型幻觉(或教师说"帮我改一下
 * 配置")时可以直接写 `<userData>/settings.json`、`agents.user.yaml`、
 * `mcp.user.yaml`、`cron.user.json`、备份目录等 —— 应用数据被非结构化文本
 * 覆盖后:设置/定时任务/渠道凭证配置损坏,且教师与日志都很难定位原因。
 *
 * 放行范围:agent 产物目录(`agent_outputs`)之下;其余 userData / 安装目录内的
 * 路径一律拒绝(教师数据应经应用 UI/IPC 写入,而不是被文件工具直写)。
 */
export function assertWritableTarget(resolvedPath: string): void {
  const target = path.resolve(resolvedPath)
  // 产物目录解析同样要防御(单测/非 Electron 环境下 resolveAgentOutputsDir 会抛)
  let outputsDir: string | null = null
  try {
    const dir = resolveAgentOutputsDir()
    if (typeof dir === 'string' && dir.length > 0) outputsDir = dir
  } catch {
    /* 无 app 环境:按未知处理 */
  }
  if (outputsDir && isWithin(outputsDir, target)) return
  const protectedRoots: string[] = []
  // 防呆: 解析不了应用数据目录(单测/非 Electron 环境)时不能因此崩掉写文件 ——
  // 保护范围退化为安装目录(生产环境两者都可用,保护完整)。
  try {
    const appData = resolveAppDataDir()
    if (typeof appData === 'string' && appData.length > 0) protectedRoots.push(appData)
  } catch {
    /* 无 app 环境:跳过该根 */
  }
  const resources = process.resourcesPath || ''
  if (resources) protectedRoots.push(path.dirname(resources)) // 安装目录
  for (const root of protectedRoots) {
    if (root && isWithin(root, target)) {
      throw new Error(
        `路径受保护,不能写入应用数据/安装目录: ${target}` +
          `(请写到教师指定的普通目录;应用自己的数据请用界面完成)`,
      )
    }
  }
}
/** home 目录(测试可通过环境变量覆盖;解析失败返回空串) */
function homeDir(): string {
  return process.env.HOME || process.env.USERPROFILE || ''
}

/**
 * batch196: 读取路径防呆 —— 拒绝把「凭据/应用私有数据」读给模型。
 *
 * 背景:`read_file`/`read_list`/`read_excel`/`read_image` 的路径来自模型,读到
 * 的内容会**发往模型服务商**。历史注释一直声称 validateFilePath 有「14 个敏感
 * 路径黑名单」,但当前实现只挡 `..` —— 注释与实现漂移,实际没有任何凭据保护:
 * 模型(或被注入的提示词)可以读 `<userData>/keystore.enc`、渠道 state、
 * `~/.ssh/id_rsa`、`~/.aws/credentials` 等并原样上传。
 *
 * 契约:应用数据目录(agent_outputs 除外)与常见凭据文件一律拒绝读取,文案说明
 * 原因;教师文档目录/项目目录等正常路径不受影响。
 *
 * batch198: 渠道出站媒体(_shared/outbound-media)复用同一口径 —— 文件内容会发到
 * IM 会话,与"发给模型"同属外发,两处必须同一份规则。
 */
const SENSITIVE_HOME_PATHS: ReadonlyArray<{ rel: string; isDir?: boolean; why: string }> = [
  { rel: '.ssh', isDir: true, why: 'SSH 私钥/配置' },
  { rel: path.join('.aws', 'credentials'), why: 'AWS 访问密钥' },
  { rel: path.join('.config', 'gcloud'), isDir: true, why: 'GCP 凭据' },
  { rel: '.netrc', why: '机器登录凭据' },
  { rel: '.pgpass', why: '数据库密码' },
  { rel: '.git-credentials', why: 'Git 凭据' },
]

export function assertReadableTarget(resolvedPath: string): void {
  const target = path.resolve(resolvedPath)
  let outputsDir: string | null = null
  try {
    const dir = resolveAgentOutputsDir()
    if (typeof dir === 'string' && dir.length > 0) outputsDir = dir
  } catch {
    /* 无 app 环境:按未知处理 */
  }
  if (outputsDir && isWithin(outputsDir, target)) return

  try {
    const appData = resolveAppDataDir()
    if (appData && isWithin(appData, target)) {
      throw new Error(
        `路径受保护,不能读取应用内部数据: ${target}` +
          `(设置/密钥/渠道状态属于应用私有数据,不应外发)`,
      )
    }
  } catch (err) {
    // 无 app 环境导致的解析失败不能当成"命中保护";真实命中以上面 throw 抛出的
    // 受保护错误为准(用 message 前缀区分,避免把保护错误吞掉)。
    if (err instanceof Error && err.message.includes('路径受保护')) throw err
  }

  const home = homeDir()
  if (home) {
    for (const item of SENSITIVE_HOME_PATHS) {
      const full = path.join(home, item.rel)
      const hit = item.isDir ? isWithin(full, target) : path.resolve(full) === target
      if (hit) {
        throw new Error(
          `路径受保护,不能读取凭据文件(${item.why}): ${target}` +
            `(凭据不应外发;如确需处理请教师先复制到普通目录)`,
        )
      }
    }
  }
}
