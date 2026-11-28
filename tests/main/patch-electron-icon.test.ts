import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { patchElectronExe } from '../../scripts/patch-electron-icon.mjs'

// 缺陷形态（batch204）：postinstall 的图标补丁把原文件改名成 electron.exe.orig 后不删。
// node_modules/electron/dist 是 electron-builder 用 EA_ELECTRON_DIST 打包时整目录抄走的目录，
// 这份 250MB 的备份被 7z 进安装包，Setup.exe 多出约 80MB、超出预算（CI 自己下载干净的
// Electron，所以只有本地会中招）。而且第二次运行时「orig」已经是上一次打过补丁的 exe，
// 没有任何脚本读它——纯死文件。

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

function harness(overrides: { rcedit?: (exe: string) => void } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ea-icon-'))
  dirs.push(dir)
  const exePath = join(dir, 'electron.exe')
  const tmpDir = join(dir, 'tmp')
  mkdirSync(tmpDir)
  writeFileSync(exePath, 'ORIGINAL')
  const log = { log: [] as string[], warn: [] as string[], error: [] as string[] }
  const logger = { log: (m: string) => log.log.push(m), warn: (m: string) => log.warn.push(m), error: (m: string) => log.error.push(m) }
  const rcedit = overrides.rcedit ?? ((exe: string) => writeFileSync(exe, 'PATCHED'))
  const run = (extra: object = {}) =>
    patchElectronExe({ exePath, iconPath: join(dir, 'icon.ico'), tmpDir, rcedit, log: logger, now: () => 1, ...extra })
  // 同步抛错也包成 rejection,方便 rejects 断言
  const attempt = (extra: object = {}) => Promise.resolve().then(() => run(extra))
  const backup = `${exePath}.orig`
  return { dir, exePath, tmpDir, log, run, attempt, backup }
}

describe('patchElectronExe', () => {
  it('replaces the exe and leaves no backup or temp file behind', () => {
    const h = harness()
    h.run()
    expect(readFileSync(h.exePath, 'utf8')).toBe('PATCHED')
    expect(existsSync(h.backup)).toBe(false)
    expect(readdirSync(h.dir).sort()).toEqual(['electron.exe', 'tmp'])
    expect(readdirSync(h.tmpDir)).toEqual([])
    expect(h.log.log.join('\n')).toContain('patched successfully')
    expect(h.log.warn).toEqual([])
  })

  it('cleans up a legacy electron.exe.orig left by the old script', () => {
    const h = harness()
    writeFileSync(h.backup, 'LEGACY LEFTOVER')
    h.run()
    expect(readFileSync(h.exePath, 'utf8')).toBe('PATCHED')
    expect(existsSync(h.backup)).toBe(false)
  })

  it('leaves the original in place when rcedit fails, and does not create a backup', async () => {
    const h = harness({
      rcedit: () => {
        throw new Error('rcedit crashed')
      },
    })
    await expect(h.attempt()).rejects.toThrow('rcedit crashed')
    expect(readFileSync(h.exePath, 'utf8')).toBe('ORIGINAL')
    expect(existsSync(h.backup)).toBe(false)
    expect(readdirSync(h.tmpDir)).toEqual([])
  })

  it('puts the original back when the patched file cannot be written', async () => {
    const h = harness()
    const full = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const attempt = h.attempt({
      copyFile: (src: string, dest: string) => {
        if (dest === h.exePath) throw full
        copyFileSync(src, dest)
      },
    })
    await expect(attempt).rejects.toThrow('disk full')
    expect(readFileSync(h.exePath, 'utf8')).toBe('ORIGINAL')
    expect(existsSync(h.backup)).toBe(false)
  })

  it('keeps the only copy of the original and says where it is when even the restore fails', async () => {
    const h = harness()
    const full = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    const locked = Object.assign(new Error('locked'), { code: 'EPERM' })
    const attempt = h.attempt({
      copyFile: (src: string, dest: string) => {
        if (dest === h.exePath) throw full
        copyFileSync(src, dest)
      },
      rename: (from: string, to: string) => {
        // 第一次改名(原件 → 备份)照常;放回去时失败
        if (from === h.backup) throw locked
        renameSync(from, to)
      },
    })
    await expect(attempt).rejects.toThrow('disk full')
    expect(existsSync(h.exePath)).toBe(false)
    expect(readFileSync(h.backup, 'utf8')).toBe('ORIGINAL')
    expect(h.log.error.join('\n')).toContain(h.backup)
  })

  it('warns with the path when the backup cannot be deleted, but keeps the patched exe', () => {
    const h = harness()
    const busy = Object.assign(new Error('busy'), { code: 'EBUSY' })
    h.run({
      unlink: (path: string) => {
        if (path === h.backup) throw busy
        unlinkSync(path)
      },
    })
    expect(readFileSync(h.exePath, 'utf8')).toBe('PATCHED')
    expect(readFileSync(h.backup, 'utf8')).toBe('ORIGINAL')
    expect(h.log.warn.join('\n')).toContain(h.backup)
    expect(h.log.warn.join('\n')).toContain('EBUSY')
    expect(readdirSync(h.tmpDir)).toEqual([])
  })
})
