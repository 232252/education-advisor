// =============================================================
// 原子写盘 — 唯一权威实现(M17b 收敛)
// 此前 fd+writeFile+fsync+close+rename 序列有三份手写副本:
//   - keystore-service.ts save()(密钥落盘)
//   - settings/persistence.ts saveNow()(设置落盘)
//   - 本模块(但缺 fsync,A6 之前的旧序列)
// 现统一为本模块的 fd+fsync 序列 + EPERM/EACCES/EBUSY/ENOENT 重试,
// 三处消费者共享同一实现——半路上断电/崩溃场景只有一份代码要修。
// =============================================================

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { delay } from './delay'

const RENAME_MAX_RETRIES = 5
const RENAME_RETRY_DELAY_MS = 100
const WRITE_MAX_RETRIES = 3
const WRITE_RETRY_DELAY_MS = 50

async function renameWithRetry(src: string, dest: string, attempt = 0): Promise<void> {
  try {
    await fsp.rename(src, dest)
  } catch (err) {
    const code = err instanceof Error ? (err as NodeJS.ErrnoException).code : undefined
    if (
      (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') &&
      attempt < RENAME_MAX_RETRIES
    ) {
      await delay(RENAME_RETRY_DELAY_MS * (attempt + 1))
      return renameWithRetry(src, dest, attempt + 1)
    }
    throw err
  }
}

/**
 * fd 打开 → 写入 → fsync → close(A6 序列,确保数据真正落盘后再 rename)。
 * fsync 是收敛的核心收益: keystore/settings 此前的手写副本都带 fsync,
 * 防止 Windows 文件缓存在 SIGKILL/断电时丢失刚 rename 的内容(R4 同类问题)。
 */
async function fdWriteWithSync(
  tmpPath: string,
  data: string | Buffer,
  encoding: BufferEncoding | undefined,
): Promise<void> {
  const fd = await fsp.open(tmpPath, 'w')
  try {
    await fd.writeFile(data, encoding)
    await fd.sync()
  } finally {
    await fd.close()
  }
}

/**
 * 写 tmp 文件,对 EPERM/EACCES/EBUSY 重试 (与 rename 同策略)。
 * 这些错误在某些环境下会被沙箱/杀毒软件间歇性触发 (如 TRAE Sandbox 拦截 Electron 主进程的 .tmp 写入)。
 * ENOENT 时重建父目录后重试(父目录可能被并发清理)。
 * 重试不影响生产环境,只是让写入更健壮。
 */
async function writeWithRetry(
  tmpPath: string,
  data: string | Buffer,
  encoding: BufferEncoding | undefined,
  attempt = 0,
): Promise<void> {
  try {
    await fdWriteWithSync(tmpPath, data, encoding)
  } catch (writeErr) {
    const code = writeErr instanceof Error ? (writeErr as NodeJS.ErrnoException).code : undefined
    if (code === 'ENOENT' && attempt < WRITE_MAX_RETRIES) {
      // 父目录可能被并发清理,重新创建后重试。
      // 防呆: attempt 必须递增 — 若目录反复消失(重建无效),旧实现
      // attempt 恒 0 → 无限递归挂死主进程;有限次后原样抛出 ENOENT。
      await fsp.mkdir(path.dirname(tmpPath), { recursive: true })
      await delay(WRITE_RETRY_DELAY_MS * (attempt + 1))
      return writeWithRetry(tmpPath, data, encoding, attempt + 1)
    }
    if (
      (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') &&
      attempt < WRITE_MAX_RETRIES
    ) {
      await delay(WRITE_RETRY_DELAY_MS * (attempt + 1))
      return writeWithRetry(tmpPath, data, encoding, attempt + 1)
    }
    throw writeErr
  }
}

export async function atomicWrite(
  filePath: string,
  data: string | Buffer,
  encoding: BufferEncoding = 'utf-8',
): Promise<void> {
  const dir = path.dirname(filePath)
  await fsp.mkdir(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  try {
    await writeWithRetry(tmpPath, data, encoding)
  } catch (writeErr) {
    // 重试仍失败,清理 tmp 后抛出
    fsp.unlink(tmpPath).catch(() => {})
    throw writeErr
  }
  await renameWithRetry(tmpPath, filePath)
  fsp.unlink(tmpPath).catch(() => {})
}

/** 本模块生成的 tmp 后缀形态: .tmp.<pid>.<ts>.<rand>,只有 atomicWrite 会产生 */
const TMP_SUFFIX_RE = /\.tmp\.\d+\.\d+\.[a-z0-9]{2,8}$/
/** 从 tmp 文件名解析写入进程 pid,解析失败返回 NaN */
function tmpOwnerPid(name: string): number {
  const seg = name.split('.tmp.')[1]?.split('.')[0]
  return seg === undefined ? Number.NaN : Number.parseInt(seg, 10)
}

/**
 * 启动时清扫原子写残留(2026-09-05 根因修复):
 * write 成功但 rename 前进程崩溃/SIGKILL 时 tmp 文件永久残留
 * (实证:userData/仓库根累积过 9 个 agents.user.yaml.tmp.*)。
 * 只在 app boot 调用一次;目录不存在(首次运行)属正常,静默跳过。
 * 跳过同 pid 的 tmp:boot 期存在在途写入(settings 频道迁移的防抖落盘,
 * 实证 2026-09-12: sweep 误删在写的 settings.json.tmp.<pid> → rename ENOENT,
 * 迁移永远落不了盘);崩溃残留来自已死进程,pid 必不相同,下次启动仍会清。
 */
export async function sweepAtomicTmpResidue(dirs: string[]): Promise<number> {
  let removed = 0
  for (const dir of dirs) {
    let entries: string[]
    try {
      entries = await fsp.readdir(dir)
    } catch {
      continue
    }
    for (const name of entries) {
      if (!TMP_SUFFIX_RE.test(name)) continue
      if (tmpOwnerPid(name) === process.pid) continue
      try {
        await fsp.unlink(path.join(dir, name))
        removed++
      } catch {
        /* 并发消失/权限问题:留给下次启动 */
      }
    }
  }
  return removed
}

/**
 * batch187: 同步版原子写 —— 供 dsh 配置/patch 等同步落盘点使用。
 *
 * 背景:这些文件(profile patch / cordis patch / AGENTS.md / 技能挂载)由 dsh 子进程
 * 在启动时读取;原实现用 `writeFileSync` 直接覆盖,**写到一半崩溃/被杀失去电力**
 * 就留下半份 YAML/MD,下次启动 dsh 解析失败 → AI 功能整体不可用且报错难懂。
 * 这里复用与异步版相同的"临时文件 + fsync + rename"序列:
 * 要么完整替换,要么保持旧文件。
 *
 * 同步 API 不做 EPERM/EACCES 重试(同步 sleep 会卡死主进程);遇到这些错误
 * 直接抛出,由调用方决定是否降级 —— 比"写坏文件"安全。
 */
export function atomicWriteSync(
  filePath: string,
  data: string | Buffer,
  opts?: 'utf8' | 'utf-8' | { mode?: number },
): void {
  const mode = typeof opts === 'object' && opts !== null ? opts.mode : undefined
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  const fd = openSync(tmpPath, 'w', mode ?? 0o644)
  try {
    writeFileSync(fd, data, typeof opts === 'string' ? 'utf-8' : 'utf-8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  try {
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      /* 清理失败不掩盖原错误 */
    }
    throw err
  }
}
