// Extract a STORE zip shipped under resources/ into userData.
//
// Electron 45 is not a fingerprint dsh 0.2.2 accepts (checked on rc.1 and
// rc.5), so the child stays on the staged node.exe and cannot read app.asar.
// The install copies one zip; the first launch (or the startup warmup) expands
// it to a real directory. A matching sha256 stamp skips that rewrite on later
// launches and on upgrades that did not change the archive.
//
// 解压走 utils/zip-extract(不用 extract-zip:它在 Node 26 上解「压缩数据超过 32 KiB」的
// DEFLATE 条目会挂死,见 zip-extract 的头注释)。
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { atomicWriteSync } from '../../utils/atomic-write'
import { extractZipTo } from '../../utils/zip-extract'

export interface BundledArchiveManifest {
  asset: string
  sha256: string
  bytes: number
  version?: string
  /** 打包时记下的、连接中心 web profile 里要停用的官方界面行（batch222，im-host-ui.ts 读） */
  uiRowsDisabled?: string[]
}

export interface EnsureArchiveOptions {
  manifestPath: string
  zipDir: string
  destDir: string
  /** Path relative to destDir that must exist once the archive is usable. */
  marker: string
}

export type EnsureArchiveResult =
  | { ok: true; root: string; skipped: boolean }
  | { ok: false; error: string }

const inflight = new Map<string, Promise<EnsureArchiveResult>>()

function stampPath(destDir: string): string {
  return `${destDir}.sha256`
}

function readManifest(path: string): BundledArchiveManifest | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as BundledArchiveManifest
    if (raw?.asset && raw.sha256 && raw.bytes > 0) return raw
    return null
  } catch {
    return null
  }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function dshRuntimeBin(root: string): string | undefined {
  const manifestPath = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  if (!existsSync(manifestPath)) return undefined
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    bin?: string | Record<string, string>
  }
  const bin = typeof manifest.bin === 'object' ? manifest.bin?.dsh : manifest.bin
  if (typeof bin !== 'string' || !bin) return undefined
  const entry = join(root, 'node_modules', '@deepseek-ai', 'dsh', bin)
  return existsSync(entry) ? entry : undefined
}

export function dshSdkEntry(root: string): string | undefined {
  const entry = join(root, 'node_modules', '@deepseek-ai', 'dsh-sdk-client', 'lib', 'index.js')
  return existsSync(entry) ? entry : undefined
}

let runtimeGate: Promise<void> = Promise.resolve()
let imGate: Promise<string | undefined> = Promise.resolve(undefined)

export function setDshRuntimeGate(pending: Promise<void>): void {
  runtimeGate = pending.then(
    () => undefined,
    () => undefined,
  )
}

export function waitForDshRuntime(): Promise<void> {
  return runtimeGate
}

export function setDshImGate(pending: Promise<string | undefined>): void {
  imGate = pending
}

export function waitForDshImRoot(): Promise<string | undefined> {
  return imGate
}

export function ensureExtractedArchive(opts: EnsureArchiveOptions): Promise<EnsureArchiveResult> {
  const existing = inflight.get(opts.destDir)
  if (existing) return existing
  const pending = extractArchive(opts).finally(() => {
    inflight.delete(opts.destDir)
  })
  inflight.set(opts.destDir, pending)
  return pending
}

async function extractArchive(opts: EnsureArchiveOptions): Promise<EnsureArchiveResult> {
  const manifest = readManifest(opts.manifestPath)
  if (!manifest) return { ok: false, error: `缺少组件清单 ${opts.manifestPath}` }
  const zipPath = join(opts.zipDir, manifest.asset)
  if (!existsSync(zipPath)) return { ok: false, error: `缺少组件压缩包 ${zipPath}` }
  const marker = join(opts.destDir, opts.marker)
  try {
    if (
      readFileSync(stampPath(opts.destDir), 'utf8').trim() === manifest.sha256 &&
      existsSync(marker)
    ) {
      return { ok: true, root: opts.destDir, skipped: true }
    }
  } catch {
    /* stamp missing: extract */
  }
  const actual = sha256File(zipPath)
  if (actual !== manifest.sha256) {
    return { ok: false, error: '组件压缩包校验失败，请重新安装应用' }
  }
  const staging = join(tmpdir(), `eaa-archive-${process.pid}-${Date.now()}`)
  try {
    mkdirSync(staging, { recursive: true })
    await extractZipTo(zipPath, staging)
    const stagedMarker = join(staging, opts.marker)
    if (!existsSync(stagedMarker)) {
      return { ok: false, error: `组件包结构异常（缺 ${opts.marker}）` }
    }
    rmSync(opts.destDir, { recursive: true, force: true })
    mkdirSync(dirname(opts.destDir), { recursive: true })
    try {
      renameSync(staging, opts.destDir)
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? String(err.code) : ''
      if (code !== 'EXDEV') throw err
      cpSync(staging, opts.destDir, { recursive: true, dereference: true })
    }
    atomicWriteSync(stampPath(opts.destDir), `${manifest.sha256}\n`, 'utf8')
    return { ok: true, root: opts.destDir, skipped: false }
  } catch (err) {
    return {
      ok: false,
      error: `组件解压失败：${err instanceof Error ? err.message : String(err)}`,
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
