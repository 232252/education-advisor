// =============================================================
// json-file — JSON 文件读取与文件名净化的共享小工具
// 收口 academic-service / profile-service 等处逐字重复的
// readFile+JSON.parse+catch 回退 与 safeName 正则(2026-09-05 小工具收口轮)
// =============================================================

import fsp from 'node:fs/promises'

/**
 * 净化文件名(防路径穿越 + 非法字符归一为下划线;保留中文)。
 * 防呆: 空串/纯空白/非字符串直接抛错 — 旧实现返回空串会拼出
 * ".json" 隐藏文件,所有空名实体共享同一份档案(数据串档)。
 */
export function safeFileName(name: string): string {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('file name must be a non-empty string')
  }
  // batch108: Windows 保留设备名(CON/NUL/PRN/AUX/COM1-9/LPT1-9)拒绝 —
  // profiles/CON.json 在 Windows 是设备路径,写入失败/异常档案建不出。
  // 大小写无关;精确匹配(含带扩展名形式 CON.txt),CONAN/COM10 不受影响。
  const stem = name.trim().replace(/\.[^.]*$/, '')
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) {
    throw new Error(`file name uses a Windows reserved device name: ${name}`)
  }
  return name.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_')
}

/**
 * 读 JSON 文件;不存在(ENOENT)返回 fallback,JSON 损坏返回 fallback 并告警。
 * 权限/IO 错误(EACCES/EISDIR 等)原样抛出 — 旧实现一律吞掉,
 * "档案读不出"与"档案不存在"不可区分,上层静默拿到空对象无从排障。
 */
export async function readJsonOr<T>(filePath: string, fallback: T): Promise<T> {
  let raw: string
  try {
    raw = await fsp.readFile(filePath, 'utf-8')
  } catch (err) {
    const code = err instanceof Error ? (err as NodeJS.ErrnoException).code : undefined
    if (code === 'ENOENT') return fallback
    throw err
  }
  try {
    return JSON.parse(raw) as T
  } catch (err) {
    console.warn(
      `[readJsonOr] corrupted JSON, using fallback: ${filePath} (${err instanceof Error ? err.message : String(err)})`,
    )
    return fallback
  }
}
