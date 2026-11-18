// =============================================================
// 日志查询 — 列文件 / 读 tail / 按级别过滤 / 文本搜索
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { ensureDir } from './file-transport'
import { loggerState } from './state'

/** 列日志文件 */
export async function listLogFiles(): Promise<
  Array<{ stream: string; date: string; name: string; sizeBytes: number }>
> {
  try {
    ensureDir()
    const files = await fsp.readdir(loggerState.logsDir)
    return files
      .filter((f) => f.endsWith('.log'))
      .map((name) => {
        const m = name.match(/^(main|chat|renderer)-(\d{4}-\d{2}-\d{2})\.log$/)
        return m ? { stream: m[1], date: m[2], name, sizeBytes: 0 } : null
      })
      .filter(
        (x): x is { stream: string; date: string; name: string; sizeBytes: number } => x !== null,
      )
      .map((x) => ({ ...x, sizeBytes: safeSize(path.join(loggerState.logsDir, x.name)) }))
      .sort((a, b) => b.date.localeCompare(a.date))
  } catch {
    return []
  }
}

function safeSize(p: string): number {
  try {
    return fs.statSync(p).size
  } catch {
    return 0
  }
}

/** batch111: 从文件尾按块反向读够行数即止 — 原 readFile 整文件再 split,
 *  日志无单文件大小轮转(仅 30 天保留),单日可达数百 MB,tail 语义却全量
 *  读入拖垮主进程。块读只取尾部所需字节,结果与全量读口径一致。 */
async function readTailLines(file: string, lines: number): Promise<string> {
  const stat = await fsp.stat(file)
  if (stat.size === 0) return ''
  const CHUNK = 64 * 1024
  const fh = await fsp.open(file, 'r')
  try {
    let pos = stat.size
    let buf = Buffer.alloc(0)
    // 多读 1 行用于判断是否已覆盖文件头(不足 lines 时返回全部)
    const need = lines + 1
    while (pos > 0) {
      const readSize = Math.min(CHUNK, pos)
      pos -= readSize
      const chunk = Buffer.alloc(readSize)
      await fh.read(chunk, 0, readSize, pos)
      buf = Buffer.concat([chunk, buf])
      // 换行数 >= need 即已覆盖所需行(尾部换行 split 出的空元素也计入)
      let nl = 0
      for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0a) nl++
      if (nl >= need) break
    }
    const all = buf.toString('utf-8').split('\n')
    return all.slice(-lines).join('\n')
  } finally {
    await fh.close()
  }
}

/** 读文件 tail */
export async function readLogTail(name: string, lines = 100): Promise<string> {
  // lines<=0 返回空串 — slice(-0) 等价 slice(0) 会返回整个文件,
  // 负数则跳过开头返回部分文件,都不是「读 0 行」的语义
  if (!Number.isFinite(lines) || lines <= 0) return ''
  try {
    // Use path.resolve + path.relative for the path-traversal check
    // rather than `file.startsWith(logsDir)`. The startsWith check is
    // fragile on macOS where /var/folders/.../T/ is a symlink to
    // /private/var/folders/.../T/: the write goes through one path
    // and the read through another, and they don't string-compare
    // equal even though they refer to the same directory.
    const file = path.resolve(loggerState.logsDir, name)
    const rel = path.relative(loggerState.logsDir, file)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return ''
    return await readTailLines(file, Math.floor(lines))
  } catch {
    return ''
  }
}

/** T3: 按 level 过滤读 tail(levels = ['debug','info','warn','error'],空数组 = 不过滤) */
export async function readLogTailByLevel(
  name: string,
  levels: string[],
  lines = 200,
): Promise<string> {
  if (!Number.isFinite(lines) || lines <= 0) return ''
  if (levels.length === 0) return readLogTail(name, lines)
  // 回看窗口至少覆盖请求行数(+1 补偿文件末尾换行 split 出的空元素),
  // 否则 lines>1000 时静默截断
  const tail = await readLogTail(name, Math.max(1000, lines) + 1)
  return tail
    .split('\n')
    .filter((l) => levels.some((lv) => l.toUpperCase().includes(`[${lv.toUpperCase()}]`)))
    .slice(-lines)
    .join('\n')
}

/** T3: 文本搜索(子串匹配,大小写不敏感) */
export async function searchLog(name: string, query: string, lines = 200): Promise<string> {
  if (!Number.isFinite(lines) || lines <= 0) return ''
  if (!query.trim()) return readLogTail(name, lines)
  // 回看窗口至少覆盖请求行数(+1 补偿文件末尾换行 split 出的空元素),
  // 否则 lines>2000 时静默截断
  const tail = await readLogTail(name, Math.max(2000, lines) + 1)
  const q = query.toLowerCase()
  return tail
    .split('\n')
    .filter((l) => l.toLowerCase().includes(q))
    .slice(-lines)
    .join('\n')
}
