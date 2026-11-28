// =============================================================
// office-kit-service — 按需补装 libreoffice-kit 的单元测试
//
// 下载→sha256 校验→解压→落位全链路：fetch 打桩返回内存里的 zip，解压走真实的
// utils/zip-extract。夹具是 DEFLATE + 目录条目 —— 真实的 office 组件 zip 就是 bsdtar 打的
// 这个形态；只有 STORE 夹具时，「DEFLATE 条目解不出来」这类缺陷盖不住。
// =============================================================

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildZip, noise } from '../../../../../tests/main/helpers/zip-fixture'
import {
  configureOfficeKit,
  ensureOfficeKit,
  extraModulesNodePath,
  OFFICE_KIT_PKG,
  officeKitDownloadUrls,
  officeKitStatus,
  resetOfficeKitConfig,
} from '../office-kit-service'

// ---- 测试环境 ----

const dirs: string[] = []
const realFetch = globalThis.fetch

function makeEnv(opts?: { kitInBundle?: boolean; zipInBundle?: Buffer }) {
  const root = mkdtempSync(join(tmpdir(), 'office-kit-'))
  dirs.push(root)
  const extraModulesDir = join(root, 'dsh-extra-modules')
  const bundledPkgDir = join(root, 'bundled', OFFICE_KIT_PKG)
  const bundledZipDir = join(root, 'bundle')
  const manifestDir = join(root, 'config')
  mkdirSync(manifestDir, { recursive: true })
  if (opts?.kitInBundle) {
    mkdirSync(join(bundledPkgDir, 'bin'), { recursive: true })
    writeFileSync(join(bundledPkgDir, 'bin', 'libreoffice-kit.exe'), 'bundled-kit')
  }
  if (opts?.zipInBundle) {
    mkdirSync(bundledZipDir, { recursive: true })
    writeFileSync(join(bundledZipDir, 'office-kit-win32-x64-0.1.5.zip'), opts.zipInBundle)
  }
  return {
    root,
    extraModulesDir,
    bundledPkgDir,
    bundledZipDir,
    manifestPath: join(manifestDir, 'office-kit.json'),
  }
}

/** 真 sha256（service 侧用 crypto 校验，清单必须写真摘要）。 */
function shaLike(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex')
}

afterEach(() => {
  resetOfficeKitConfig()
  globalThis.fetch = realFetch
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

/**
 * 主程序夹具是 64 KiB 不可压缩数据:真实的 kit 里全是这么大的二进制,而且「压缩数据超过
 * 32 KiB 的条目」正是旧解压依赖(extract-zip)在 Node 26 上挂死的触发条件 —— 几十字节
 * 的假内容在哪个 Node 上都解得出来,拿它当夹具等于没测。
 */
const KIT_BINARY = noise(64 * 1024)

/** 与真实资产同形态：bsdtar 打的 DEFLATE 包，带目录条目；主二进制在 bin/ 子目录。 */
function kitZip(): Buffer {
  return buildZip([
    { name: 'libreoffice-kit-win32-x64/', data: Buffer.alloc(0) },
    { name: 'libreoffice-kit-win32-x64/bin/', data: Buffer.alloc(0) },
    {
      name: 'libreoffice-kit-win32-x64/bin/libreoffice-kit.exe',
      data: KIT_BINARY,
      method: 8,
    },
    {
      name: 'libreoffice-kit-win32-x64/package.json',
      data: Buffer.from('{"name":"@deepseek-ai/libreoffice-kit-win32-x64","version":"0.1.5"}'),
      method: 8,
    },
  ])
}

describe('officeKitStatus', () => {
  it('bundled 平台包在（开发态）→ ready/bundled，ensure 直接 ok', async () => {
    const env = makeEnv({ kitInBundle: true })
    configureOfficeKit({
      extraModulesDir: env.extraModulesDir,
      manifestPath: env.manifestPath,
      appVersion: '3.3.5',
      bundledPkgDir: env.bundledPkgDir,
    })
    expect(officeKitStatus()).toEqual({ state: 'ready', source: 'bundled' })
    await expect(ensureOfficeKit()).resolves.toEqual({ ok: true })
  })

  it('未配置 / 无清单 → unknown；有清单无组件 → missing', () => {
    expect(officeKitStatus().state).toBe('unknown')
    const env = makeEnv()
    configureOfficeKit({
      extraModulesDir: env.extraModulesDir,
      manifestPath: env.manifestPath,
      appVersion: '3.3.5',
      bundledPkgDir: env.bundledPkgDir,
    })
    // 清单还没写 → unknown
    expect(officeKitStatus().state).toBe('unknown')
    writeFileSync(
      env.manifestPath,
      JSON.stringify({ asset: 'a.zip', sha256: 'a'.repeat(64), bytes: 10, kitVersion: '0.1.5' }),
      'utf8',
    )
    expect(officeKitStatus().state).toBe('missing')
  })
})

describe('officeKitDownloadUrls', () => {
  it('GitHub 直连 + ghfast 加速，挂在本版 release 上', () => {
    const urls = officeKitDownloadUrls(
      {
        asset: 'office-kit-win32-x64-0.1.5.zip',
        sha256: 'a'.repeat(64),
        bytes: 1,
        kitVersion: '0.1.5',
      },
      '3.3.5',
    )
    expect(urls).toEqual([
      'https://github.com/232252/education-advisor/releases/download/v3.3.5/office-kit-win32-x64-0.1.5.zip',
      'https://ghfast.top/https://github.com/232252/education-advisor/releases/download/v3.3.5/office-kit-win32-x64-0.1.5.zip',
    ])
  })
})

describe('ensureOfficeKit 下载→校验→解压', () => {
  it('全链路：下载、解压落位、写戳；二次调用直接 ok', async () => {
    const env = makeEnv()
    const zip = kitZip()
    writeFileSync(
      env.manifestPath,
      JSON.stringify({
        asset: 'office-kit-win32-x64-0.1.5.zip',
        sha256: shaLike(zip),
        bytes: zip.length,
        kitVersion: '0.1.5',
      }),
      'utf8',
    )
    configureOfficeKit({
      extraModulesDir: env.extraModulesDir,
      manifestPath: env.manifestPath,
      appVersion: '3.3.5',
      bundledPkgDir: env.bundledPkgDir,
    })

    let fetches = 0
    globalThis.fetch = (async () => {
      fetches += 1
      return new Response(new Uint8Array(zip), {
        status: 200,
        headers: { 'content-length': String(zip.length) },
      })
    }) as typeof fetch

    const progress: string[] = []
    const result = await ensureOfficeKit((m) => progress.push(m))
    expect(result.ok).toBe(true)
    const exe = join(env.extraModulesDir, OFFICE_KIT_PKG, 'bin', 'libreoffice-kit.exe')
    expect(existsSync(exe)).toBe(true)
    expect(readFileSync(exe).equals(KIT_BINARY)).toBe(true)
    expect(existsSync(join(env.extraModulesDir, 'office-kit.stamp'))).toBe(true)
    expect(officeKitStatus()).toMatchObject({ state: 'ready', source: 'downloaded' })
    expect(progress.some((m) => m.includes('office 组件就绪'))).toBe(true)

    // 已就绪：再 ensure 不再发请求
    await ensureOfficeKit()
    expect(fetches).toBe(1)
    expect(extraModulesNodePath()).toBe(env.extraModulesDir)
  }, 30_000)

  it('首源 404 → ghfast 镜像兜底成功', async () => {
    const env = makeEnv()
    const zip = kitZip()
    writeFileSync(
      env.manifestPath,
      JSON.stringify({
        asset: 'office-kit-win32-x64-0.1.5.zip',
        sha256: shaLike(zip),
        bytes: zip.length,
        kitVersion: '0.1.5',
      }),
      'utf8',
    )
    configureOfficeKit({
      extraModulesDir: env.extraModulesDir,
      manifestPath: env.manifestPath,
      appVersion: '3.3.5',
      bundledPkgDir: env.bundledPkgDir,
    })
    const seen: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      seen.push(url)
      if (url.startsWith('https://github.com/')) {
        return new Response('not found', { status: 404 })
      }
      return new Response(new Uint8Array(zip), { status: 200 })
    }) as typeof fetch

    const result = await ensureOfficeKit()
    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(2)
    expect(seen[1]).toContain('ghfast.top')
  }, 30_000)

  it('随包 zip 在位 → 本地解压不联网，戳带 bundled-zip 来源', async () => {
    const env = makeEnv({ zipInBundle: kitZip() })
    const zip = kitZip()
    writeFileSync(
      env.manifestPath,
      JSON.stringify({
        asset: 'office-kit-win32-x64-0.1.5.zip',
        sha256: shaLike(zip),
        bytes: zip.length,
        kitVersion: '0.1.5',
      }),
      'utf8',
    )
    configureOfficeKit({
      extraModulesDir: env.extraModulesDir,
      manifestPath: env.manifestPath,
      appVersion: '3.3.5',
      bundledPkgDir: env.bundledPkgDir,
      bundledZipDir: env.bundledZipDir,
    })
    let fetches = 0
    globalThis.fetch = (async () => {
      fetches += 1
      throw new Error('断网也不该走到下载')
    }) as typeof fetch

    const result = await ensureOfficeKit()
    expect(result.ok).toBe(true)
    expect(fetches).toBe(0)
    const exe = join(env.extraModulesDir, OFFICE_KIT_PKG, 'bin', 'libreoffice-kit.exe')
    expect(readFileSync(exe).equals(KIT_BINARY)).toBe(true)
    expect(readFileSync(join(env.extraModulesDir, 'office-kit.stamp'), 'utf8')).toBe(
      `${shaLike(zip)}\nbundled-zip\n`,
    )
    expect(officeKitStatus()).toMatchObject({ state: 'ready', source: 'bundled' })
  }, 30_000)

  it('随包 zip 损坏 → 自动落在线修复通道并成功', async () => {
    const env = makeEnv({ zipInBundle: Buffer.from('corrupted-zip-bytes') })
    const zip = kitZip()
    writeFileSync(
      env.manifestPath,
      JSON.stringify({
        asset: 'office-kit-win32-x64-0.1.5.zip',
        sha256: shaLike(zip),
        bytes: zip.length,
        kitVersion: '0.1.5',
      }),
      'utf8',
    )
    configureOfficeKit({
      extraModulesDir: env.extraModulesDir,
      manifestPath: env.manifestPath,
      appVersion: '3.3.5',
      bundledPkgDir: env.bundledPkgDir,
      bundledZipDir: env.bundledZipDir,
    })
    globalThis.fetch = (async () =>
      new Response(new Uint8Array(zip), {
        status: 200,
        headers: { 'content-length': String(zip.length) },
      })) as typeof fetch

    const result = await ensureOfficeKit()
    expect(result.ok).toBe(true)
    expect(readFileSync(join(env.extraModulesDir, 'office-kit.stamp'), 'utf8')).toBe(
      `${shaLike(zip)}\ndownload\n`,
    )
    expect(officeKitStatus()).toMatchObject({ state: 'ready', source: 'downloaded' })
  }, 30_000)

  it('sha256 不匹配 → 报错并删除损坏 zip', async () => {
    const env = makeEnv()
    const zip = kitZip()
    writeFileSync(
      env.manifestPath,
      JSON.stringify({
        asset: 'office-kit-win32-x64-0.1.5.zip',
        sha256: 'f'.repeat(64),
        bytes: zip.length,
        kitVersion: '0.1.5',
      }),
      'utf8',
    )
    configureOfficeKit({
      extraModulesDir: env.extraModulesDir,
      manifestPath: env.manifestPath,
      appVersion: '3.3.5',
      bundledPkgDir: env.bundledPkgDir,
    })
    globalThis.fetch = (async () =>
      new Response(new Uint8Array(zip), { status: 200 })) as typeof fetch

    const result = await ensureOfficeKit()
    expect(result.ok).toBe(false)
    expect(result.error).toContain('校验失败')
    expect(existsSync(join(env.extraModulesDir, 'office-kit-win32-x64-0.1.5.zip'))).toBe(false)
  }, 30_000)
})
