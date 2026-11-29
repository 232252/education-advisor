// =============================================================
// 按修改时间清理目录里的过期普通文件(子目录不碰;失败静默)。
// 渠道收到的附件与 WebUI 上传暂存共用:两边都是「收到的东西先落盘、过几天就没用了」。
// 不依赖 electron 与日志——放进任何启动路径都不会把别的模块拖进来。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'

export interface PruneOldFilesOptions {
  /** 不许删的文件(绝对路径)——设置里引用了暂存目录里的文件时用它 */
  keep?: Iterable<string>
}

/** 删掉 dir 下修改时间早于 retentionDays 天前的普通文件;目录不存在按无事发生 */
export async function pruneOldFiles(
  dir: string,
  retentionDays: number,
  opts: PruneOldFilesOptions = {},
): Promise<void> {
  try {
    const root = path.resolve(dir)
    const keep = new Set([...(opts.keep ?? [])].map((p) => path.resolve(p)))
    const entries = await fsp.readdir(root)
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
    for (const entry of entries) {
      try {
        const target = path.resolve(root, entry)
        // 目录项名来自 readdir,本不含分隔符;解析后仍在 root 之下才动手(双保险)
        if (target === root || !target.startsWith(root + path.sep) || keep.has(target)) continue
        const stat = await fsp.stat(target)
        if (stat.isFile() && stat.mtimeMs < cutoff) {
          await fsp.unlink(target)
        }
      } catch {
        /* 单个文件清理失败忽略 */
      }
    }
  } catch {
    /* 目录不存在等忽略 */
  }
}
