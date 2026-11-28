// scripts/patch-electron-icon.mjs
// =============================================================
// 开发模式下用 rcedit 将 electron.exe 的图标和元信息替换为自定义值,
// 使 Windows 任务栏右键菜单显示正确的应用名称和图标。
// 在 postinstall 时自动执行; 若 rcedit 不可用则静默跳过。
//
// 备份只活在替换那一瞬间:替换成功即删除。这里曾把原文件改名成 electron.exe.orig
// 后从不清理——而 node_modules/electron/dist 正是 electron-builder 用
// EA_ELECTRON_DIST 打包时整目录抄走的目录,250MB 的备份被 7z 进安装包,
// Setup.exe 因此多出约 80MB(2026-11-28 本地打包超预算的直接原因)。
// =============================================================

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, renameSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const require = createRequire(import.meta.url)

const ELECTRON_EXE = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const ICO_PATH = join(ROOT, 'resources', 'icon.ico')

/**
 * 用 rcedit 改好的副本替换 exe。
 * - 先复制到临时文件再改(rcedit 在某些目录下会被安全软件拦写入),原文件只在最后一步被动;
 * - 替换 = 先把原文件改名成 <exe>.orig(避免 "device busy"),再把副本写回;
 *   写回失败就把原文件放回去,不放回就明说原文件在哪;
 * - 替换成功后删除备份。删不掉(原文件还被占用)只告警不算失败:备份留在
 *   node_modules/electron/dist 里,打包时 afterPack 会把它剔掉。
 * rcedit / 文件操作都从参数进,便于在临时目录里测。
 */
export function patchElectronExe({
  exePath,
  iconPath,
  rcedit,
  tmpDir,
  log = console,
  now = Date.now,
  copyFile = copyFileSync,
  rename = renameSync,
  unlink = unlinkSync,
}) {
  const tmpExe = join(tmpDir, `electron_patch_${now()}.exe`)
  const backup = `${exePath}.orig`
  copyFile(exePath, tmpExe)
  let moved = false // 原文件已改名成备份
  let replaced = false // 新副本已写回
  try {
    rcedit(tmpExe, iconPath)
    rename(exePath, backup)
    moved = true
    copyFile(tmpExe, exePath)
    replaced = true
    log.log('[patch-electron-icon] electron.exe patched successfully')
  } catch (err) {
    if (moved && !replaced) {
      try {
        rename(backup, exePath)
        moved = false
      } catch {
        log.error(
          `[patch-electron-icon] 替换失败且原文件没能放回:原文件在 ${backup}。重新安装 Electron 后再试(node node_modules/electron/install.js)。`,
        )
      }
    }
    throw err
  } finally {
    try {
      unlink(tmpExe)
    } catch {
      /* ignore */
    }
    if (replaced) {
      try {
        unlink(backup)
      } catch (err) {
        log.warn(
          `[patch-electron-icon] 没能删掉备份 ${backup}(${err.code ?? err.message}):它留在 node_modules/electron/dist 里,本地打包会被带上——关掉正在运行的 Electron 后删掉它(打包时 afterPack 也会剔除)。`,
        )
      }
    }
  }
}

function main() {
  if (!existsSync(ELECTRON_EXE)) {
    console.log('[patch-electron-icon] electron.exe not found, skipping')
    return
  }
  if (!existsSync(ICO_PATH)) {
    console.log('[patch-electron-icon] icon.ico not found, skipping')
    return
  }

  let rceditBin
  try {
    // require.resolve('rcedit') 指向 lib/index.js, 向上一级即为包根目录
    const pkgRoot = resolve(dirname(require.resolve('rcedit')), '..')
    rceditBin = join(pkgRoot, 'bin', 'rcedit-x64.exe')
    if (!existsSync(rceditBin)) {
      rceditBin = join(pkgRoot, 'bin', 'rcedit.exe')
    }
  } catch {
    console.log('[patch-electron-icon] rcedit not installed, skipping')
    return
  }

  if (!existsSync(rceditBin)) {
    console.log('[patch-electron-icon] rcedit binary not found, skipping')
    return
  }

  try {
    patchElectronExe({
      exePath: ELECTRON_EXE,
      iconPath: ICO_PATH,
      tmpDir: tmpdir(),
      rcedit: (exe) => {
        execFileSync(rceditBin, [
          exe,
          '--set-icon', ICO_PATH,
          '--set-version-string', 'ProductName', 'Education Advisor',
          '--set-version-string', 'FileDescription', 'Education Advisor',
          '--set-version-string', 'CompanyName', 'Education Advisor',
          '--set-version-string', 'LegalCopyright', 'Copyright 2026',
          '--set-version-string', 'OriginalFilename', 'Education Advisor.exe',
          '--set-version-string', 'InternalName', 'Education Advisor',
          '--set-file-version', '0.1.0',
          '--set-product-version', '0.1.0',
        ], { stdio: 'pipe' })
      },
    })
  } catch (err) {
    console.warn('[patch-electron-icon] Failed to patch (non-fatal):', err.message || err)
  }
}

// 只有被直接执行(postinstall 的 `node scripts/patch-electron-icon.mjs`)才跑;
// 被测试 import 时不碰真实的 electron.exe。
const invokedDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
if (invokedDirectly) main()
