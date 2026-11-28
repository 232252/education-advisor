// =============================================================
// 日志导出 — 导出到指定路径(含系统关键目录安全约束)
//
// T3: 导出日志到指定路径(返回写出字节数)
// H-3 修复: 对 targetPath 做安全约束,防止渲染进程被攻破后覆盖任意系统文件
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { atomicWrite } from '../atomic-write'
import { loggerState } from './state'

/** T3: 导出日志到指定路径(返回写出字节数)
 *  H-3 修复: 对 targetPath 做安全约束,防止渲染进程被攻破后覆盖任意系统文件 */
export async function exportLog(name: string, targetPath: string): Promise<number> {
  try {
    // See readLogTail for why we use path.relative rather than startsWith.
    const file = path.resolve(loggerState.logsDir, name)
    const rel = path.relative(loggerState.logsDir, file)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return 0
    // H-3: targetPath 安全校验
    if (typeof targetPath !== 'string' || targetPath.length === 0) return 0
    if (targetPath.includes('\0')) return 0
    // 拒绝路径中包含 .. 段(路径穿越)
    const targetSegments = targetPath.split(/[\\/]/)
    if (targetSegments.includes('..')) return 0
    // 必须是绝对路径(防止相对路径写到意外位置)
    if (!path.isAbsolute(targetPath)) return 0
    // 拒绝写入到系统关键目录(防止覆盖系统文件)
    const sysBlockedPrefixes = getSystemBlockedPrefixes()
    // batch131: Windows 设备路径前缀 \\?\ / \\.\ 不被 path.normalize 消除,
    // '\\?\C:\...\Startup\x.log' 与黑名单前缀比对失配放行写盘(Startup
    // 无需管理员即持久化执行)。剥前缀后再比对;UNC 管理共享(\\server\C$)
    // 可远程映射系统盘,一律拒绝。
    let guardTarget = targetPath
    if (process.platform === 'win32') {
      if (/^\\\\[^\\]+\\[A-Za-z]\$/.test(guardTarget)) return 0
      guardTarget = guardTarget.replace(/^\\\\[?.]\\/, '')
    }
    const normalizedTarget = path.normalize(guardTarget)
    // batch90: Windows 路径大小写不敏感,path.normalize 不改大小写 →
    // 'c:\windows\evil.log' / 'C:\WINDOWS\evil.log' 都能绕过 startsWith 比对
    // 被实际写盘(写 Startup 目录即持久化执行)。Windows 侧统一小写化后比较;
    // POSIX 大小写敏感,保持原口径不误伤 /ETC 这类合法同名目录。
    const caseInsensitive = process.platform === 'win32'
    const cmpTarget = caseInsensitive ? normalizedTarget.toLowerCase() : normalizedTarget
    for (const blocked of sysBlockedPrefixes) {
      const cmpBlocked = caseInsensitive ? blocked.toLowerCase() : blocked
      if (
        cmpTarget === cmpBlocked ||
        cmpTarget.startsWith(cmpBlocked + path.sep) ||
        cmpTarget.startsWith(`${cmpBlocked}/`)
      ) {
        return 0
      }
    }
    const content = await fsp.readFile(file, 'utf-8')
    // batch188: 原子写 —— 导出目标是教师选的已有路径,writeFile 先截断再写:
    // 磁盘满/被占用/中途失败会毁掉原文件并只留半份日志(排查时反而丢失证据)。
    await atomicWrite(targetPath, content)
    return Buffer.byteLength(content, 'utf-8')
  } catch {
    return 0
  }
}

/** H-3: 返回系统关键目录列表(导出到这些路径会破坏系统) */
export function getSystemBlockedPrefixes(): string[] {
  const home = process.env.HOME || process.env.USERPROFILE || ''
  const prefixes: string[] = []
  if (process.platform === 'win32') {
    prefixes.push('C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData')
    if (home) {
      prefixes.push(
        path.join(
          home,
          'AppData',
          'Roaming',
          'Microsoft',
          'Windows',
          'Start Menu',
          'Programs',
          'Startup',
        ),
      )
    }
  } else {
    // Unix-like (linux / macOS)
    prefixes.push('/etc', '/usr', '/bin', '/sbin', '/boot', '/var', '/sys', '/dev', '/proc')
    if (home) {
      prefixes.push(path.join(home, '.ssh'))
    }
  }
  return prefixes
}
