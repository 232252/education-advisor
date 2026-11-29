// =============================================================
// batch 213 — 发布资产整理:同名的更新描述文件合并成一份(scripts/lib/release-assets.mjs)
//
// 缺陷形态:mac 的 x64、arm64 是两个构建任务,各自产出一份 latest-mac.yml。发布任务把两个
// 都交给上传动作,它们是同一个资产名 —— 动作先删旧的再传新的,两路并发时一路撞 404,
// v3.3.7-beta.9 的 Release 因此少了 latest-mac.yml、工作流判失败、下游 Gitee 同步被跳过。
// 就算没撞上,谁后传谁赢也是随机的:x64 的机器读到只列 arm64 的那份,更新就断了。
//
// 契约:
//   - mergeUpdateInfo:同名的几份描述合并成一份 —— version 必须一致,files 按出现顺序拼接、
//     按 url 去重,releaseDate 取最晚,其余字段各份必须相同;顶层 path / sha512 指向第一个文件;
//   - stageReleaseAssets:把要发布的文件平铺到一个目录 —— 目标名天然唯一,同一个名字来自
//     两处且内容不同就报错;只收安装包(含更新器要用的 mac zip)、blockmap、更新描述、
//     office-kit 的 zip、校验和;
//   - release.yml 的上传步骤只认这个平铺目录(旧的两处同名都匹配的写法不许回来),
//     上传后逐个核对资产齐全。
// =============================================================

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { stringify } from 'yaml'
import { describe, expect, it } from 'vitest'
import { tempDir } from './helpers/temp-dir'
import { formatUpdateInfo, mergeUpdateInfo, stageReleaseAssets } from '../../scripts/lib/release-assets.mjs'

const REPO = join(import.meta.dirname, '../..')

const macInfo = (arch: string, sha: string, date: string) => ({
  version: '3.3.7-beta.9',
  files: [{ url: `Education-Advisor-${arch}.zip`, sha512: sha, size: 150_000_000 + arch.length }],
  releaseDate: date,
})

describe('mergeUpdateInfo', () => {
  it('returns a single document untouched', () => {
    const data = macInfo('arm64', 'sha-arm64', '2026-11-28T19:10:00.000Z')
    expect(mergeUpdateInfo([{ file: 'a/latest-mac.yml', data }])).toEqual(data)
  })

  it('joins the per-arch file lists in order and keeps the latest release date', () => {
    const merged = mergeUpdateInfo([
      { file: 'x64/latest-mac.yml', data: macInfo('x64', 'sha-x64', '2026-11-28T19:10:00.000Z') },
      { file: 'arm64/latest-mac.yml', data: macInfo('arm64', 'sha-arm64', '2026-11-28T19:12:00.000Z') },
    ])
    expect(merged.files.map((file) => file.url)).toEqual(['Education-Advisor-x64.zip', 'Education-Advisor-arm64.zip'])
    expect(merged.releaseDate).toBe('2026-11-28T19:12:00.000Z')
    expect(merged.version).toBe('3.3.7-beta.9')
  })

  it('lists each url once even when a document repeats it', () => {
    const shared = { url: 'Education-Advisor.dmg', sha512: 'sha-dmg', size: 1 }
    const x64 = { version: '1.0.0', files: [shared, { url: 'x64.zip', sha512: 'a' }] }
    const arm64 = { version: '1.0.0', files: [shared, { url: 'arm64.zip', sha512: 'b' }] }
    const merged = mergeUpdateInfo([
      { file: 'x64/latest-mac.yml', data: x64 },
      { file: 'arm64/latest-mac.yml', data: arm64 },
    ])
    expect(merged.files.map((file) => file.url)).toEqual(['Education-Advisor.dmg', 'x64.zip', 'arm64.zip'])
  })

  it('points the top-level path / sha512 at the first file (the single-file fields readers fall back to)', () => {
    const win = (arch: string) => ({
      version: '1.0.0',
      files: [{ url: `Setup-${arch}.exe`, sha512: `sha-${arch}` }],
      path: `Setup-${arch}.exe`,
      sha512: `sha-${arch}`,
      releaseDate: '2026-11-28T19:10:00.000Z',
    })
    const merged = mergeUpdateInfo([
      { file: 'x64/latest.yml', data: win('x64') },
      { file: 'arm64/latest.yml', data: win('arm64') },
    ])
    expect(merged.path).toBe('Setup-x64.exe')
    expect(merged.sha512).toBe('sha-x64')
    expect(merged.files).toHaveLength(2)
  })

  it('refuses to mix versions or differing fields, and says which files disagree', () => {
    const older = { ...macInfo('arm64', 'sha-arm64', '2026-11-28T19:12:00.000Z'), version: '3.3.7-beta.8' }
    expect(() =>
      mergeUpdateInfo([
        { file: 'x64/latest-mac.yml', data: macInfo('x64', 'sha-x64', '2026-11-28T19:10:00.000Z') },
        { file: 'arm64/latest-mac.yml', data: older },
      ]),
    ).toThrow(/3\.3\.7-beta\.8[\s\S]*arm64\/latest-mac\.yml[\s\S]*3\.3\.7-beta\.9[\s\S]*x64\/latest-mac\.yml/)

    const stagedRollout = { ...macInfo('arm64', 'sha-arm64', '2026-11-28T19:10:00.000Z'), stagingPercentage: 10 }
    expect(() =>
      mergeUpdateInfo([
        { file: 'x64/latest-mac.yml', data: macInfo('x64', 'sha-x64', '2026-11-28T19:10:00.000Z') },
        { file: 'arm64/latest-mac.yml', data: stagedRollout },
      ]),
    ).toThrow(/stagingPercentage/)
  })

  it('survives the YAML round trip with the long hashes intact', () => {
    const sha = 'a'.repeat(60) + '/' + 'b'.repeat(40) + '='
    const text = formatUpdateInfo(macInfo('arm64', sha, '2026-11-28T19:10:00.000Z'))
    const merged = mergeUpdateInfo([{ file: 'arm64/latest-mac.yml', data: macInfo('arm64', sha, '2026-11-28T19:10:00.000Z') }])
    expect(merged.files[0].sha512).toBe(sha)
    expect(text).toContain(`sha512: ${sha}`)
  })

  // 直接用装在仓库里的那份更新器代码来验(不启动 Electron,只加载它挑文件的两个函数):
  // 「合并后的描述在两种机器上各挑中什么」不靠读源码推断。上游改了内部路径时这里会先红。
  it('picks the right zip on each kind of Mac, with electron-updater\'s own selection code', () => {
    type Resolved = { url: URL; info: { url: string } }
    const updaterRequire = createRequire(import.meta.url)
    const { MacUpdater } = updaterRequire('electron-updater/out/MacUpdater.js') as {
      MacUpdater: { filterFilesForArch: (files: Resolved[], arm64: boolean) => Resolved[] }
    }
    const { findFile, resolveFiles } = updaterRequire('electron-updater/out/providers/Provider.js') as {
      findFile: (files: Resolved[], extension: string, not: string[]) => Resolved | null
      resolveFiles: (info: object, baseUrl: string) => Resolved[]
    }
    const zipFor = (data: object, arm64: boolean) =>
      findFile(MacUpdater.filterFilesForArch(resolveFiles(data, 'https://example.invalid/releases/download/v1/'), arm64), 'zip', ['pkg', 'dmg'])?.info.url

    const merged = mergeUpdateInfo([
      { file: 'arm64/latest-mac.yml', data: macInfo('arm64', 'sha-arm64', '2026-11-28T19:12:00.000Z') },
      { file: 'x64/latest-mac.yml', data: macInfo('x64', 'sha-x64', '2026-11-28T19:10:00.000Z') },
    ])
    expect(zipFor(merged, true)).toBe('Education-Advisor-arm64.zip')
    expect(zipFor(merged, false)).toBe('Education-Advisor-x64.zip')

    // 只列一个架构的那份(两个构建任务谁后传谁赢)在另一种机器上没有文件可挑
    const arm64Only = macInfo('arm64', 'sha-arm64', '2026-11-28T19:12:00.000Z')
    expect(zipFor(arm64Only, true)).toBe('Education-Advisor-arm64.zip')
    expect(() => zipFor(arm64Only, false)).toThrow(/No files provided/)
  })
})

describe('stageReleaseAssets', () => {
  const write = (root: string, relative: string, content: string) => {
    const target = join(root, relative)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
    return target
  }

  /** 一个缩小版的发布目录:四种构建产物 + office-kit + 校验和 */
  const build = (root: string, arm64Version = '3.3.7-beta.9') => {
    const artifacts = join(root, 'artifacts')
    write(artifacts, 'installer-win-x64/release-v11/Education-Advisor-Setup.exe', 'setup')
    write(artifacts, 'installer-win-x64/release-v11/Education-Advisor-Setup.exe.blockmap', 'bm')
    write(
      artifacts,
      'installer-win-x64/release-v11/latest.yml',
      stringify({ version: '3.3.7-beta.9', files: [{ url: 'Education-Advisor-Setup.exe', sha512: 's' }], path: 'Education-Advisor-Setup.exe', sha512: 's', releaseDate: '2026-11-28T19:10:00.000Z' }, { lineWidth: 0 }),
    )
    write(artifacts, 'installer-win-x64/site-build/assets/media/eea-intro.mp4', 'video')
    write(artifacts, 'installer-mac-x64/release-v11/Education-Advisor-x64.dmg', 'dmg-x64')
    write(artifacts, 'installer-mac-x64/release-v11/Education-Advisor-x64.zip', 'zip-x64')
    write(
      artifacts,
      'installer-mac-x64/release-v11/latest-mac.yml',
      stringify(macInfo('x64', 'sha-x64', '2026-11-28T19:10:00.000Z'), { lineWidth: 0 }),
    )
    write(artifacts, 'installer-mac-arm64/release-v11/Education-Advisor-arm64.dmg', 'dmg-arm64')
    write(
      artifacts,
      'installer-mac-arm64/release-v11/latest-mac.yml',
      stringify({ ...macInfo('arm64', 'sha-arm64', '2026-11-28T19:12:00.000Z'), version: arm64Version }, { lineWidth: 0 }),
    )
    write(artifacts, 'installer-linux-x64/release-v11/Education-Advisor.AppImage', 'appimage')
    write(artifacts, 'installer-linux-x64/release-v11/latest-linux.yml', 'version: 3.3.7-beta.9\n')
    write(artifacts, 'office-kit/office-kit-win32-x64-0.1.5.zip', 'kit')
    return artifacts
  }

  it('stages one file per asset name, with the mac update info merged for both arches', () => {
    const root = tempDir('release-assets-')
    const artifacts = build(root)
    const result = stageReleaseAssets(artifacts)

    // 按字符码排序(与机器语言无关):每个资产名只出现一次
    expect(result.staged.map((file) => file.name)).toEqual([
      'Education-Advisor-Setup.exe',
      'Education-Advisor-Setup.exe.blockmap',
      'Education-Advisor-arm64.dmg',
      'Education-Advisor-x64.dmg',
      'Education-Advisor-x64.zip',
      'Education-Advisor.AppImage',
      'latest-linux.yml',
      'latest-mac.yml',
      'latest.yml',
      'office-kit-win32-x64-0.1.5.zip',
    ])
    expect(result.merged).toEqual(['latest-mac.yml'])

    const merged = readFileSync(join(artifacts, 'stage', 'latest-mac.yml'), 'utf8')
    expect(merged).toContain('Education-Advisor-x64.zip')
    expect(merged).toContain('Education-Advisor-arm64.zip')
    expect(merged).toContain('sha-x64')
    expect(merged).toContain('sha-arm64')
    expect(merged).toContain('releaseDate: ')

    // 原样搬过来的文件内容不变
    expect(readFileSync(join(artifacts, 'stage', 'Education-Advisor-Setup.exe'), 'utf8')).toBe('setup')
    expect(result.staged.every((file) => file.bytes > 0)).toBe(true)
  })

  it('copies a lone update info byte for byte; only a merged one is written again, timestamp still a string', () => {
    const root = tempDir('release-assets-')
    const artifacts = build(root)
    stageReleaseAssets(artifacts)
    expect(readFileSync(join(artifacts, 'stage', 'latest.yml'), 'utf8')).toBe(
      readFileSync(join(artifacts, 'installer-win-x64', 'release-v11', 'latest.yml'), 'utf8'),
    )
    const merged = readFileSync(join(artifacts, 'stage', 'latest-mac.yml'), 'utf8')
    expect(merged).toMatch(/^releaseDate: '2026-11-28T19:12:00\.000Z'$/m)

    // 更新器自己用的解析器是 js-yaml:不带引号的 ISO 时间会被读成 Date 对象
    const updaterRequire = createRequire(import.meta.url)
    const { parseUpdateInfo } = updaterRequire('electron-updater/out/providers/Provider.js') as {
      parseUpdateInfo: (raw: string) => { releaseDate: unknown; files: { url: string }[] }
    }
    const parsed = parseUpdateInfo(merged)
    expect(parsed.releaseDate).toBe('2026-11-28T19:12:00.000Z')
    // 按目录名的字符码顺序拼接(与运行机器的语言设置无关)
    expect(parsed.files.map((file) => file.url)).toEqual(['Education-Advisor-arm64.zip', 'Education-Advisor-x64.zip'])
    expect(parseUpdateInfo('releaseDate: 2026-11-28T19:12:00.000Z\n').releaseDate).toBeInstanceOf(Date)
  })

  it('leaves out what was never published: the intro video', () => {
    const root = tempDir('release-assets-')
    const artifacts = build(root)
    const names = stageReleaseAssets(artifacts).staged.map((file) => file.name)
    expect(names).not.toContain('eea-intro.mp4')
    // mac 的 zip 要发:更新器只从 zip 安装(v3.3.3 有、之后的版本漏了)
    expect(names).toContain('Education-Advisor-x64.zip')
  })

  it('is safe to run again: the staging directory is rebuilt from scratch', () => {
    const root = tempDir('release-assets-')
    const artifacts = build(root)
    const first = stageReleaseAssets(artifacts)
    writeFileSync(join(artifacts, 'stage', 'left-over-from-a-failed-run.txt'), 'x')
    const second = stageReleaseAssets(artifacts)
    expect(second).toEqual(first)
    expect(second.staged.map((file) => file.name)).not.toContain('left-over-from-a-failed-run.txt')
  })

  it('refuses two different files that would land under the same asset name', () => {
    const root = tempDir('release-assets-')
    const artifacts = build(root)
    write(artifacts, 'installer-win-arm64/release-v11/Education-Advisor-Setup.exe', 'setup-arm64')
    expect(() => stageReleaseAssets(artifacts)).toThrow(/Education-Advisor-Setup\.exe[\s\S]*installer-win-arm64[\s\S]*installer-win-x64/)
  })

  it('refuses a mixed release: the update infos must all describe one version', () => {
    const root = tempDir('release-assets-')
    expect(() => stageReleaseAssets(build(root, '3.3.7-beta.8'))).toThrow(/3\.3\.7-beta\.8/)
  })

  it('refuses an empty download: at least one installer must be there', () => {
    const root = tempDir('release-assets-')
    expect(() => stageReleaseAssets(join(root, 'nothing'), join(root, 'stage'))).toThrow(/安装包/)
  })
})

describe('release workflow', () => {
  const workflow = readFileSync(join(REPO, '.github', 'workflows', 'release.yml'), 'utf8')
  const publish = workflow.slice(workflow.indexOf('  publish:'))
  const stageStep = publish.indexOf('      - name: Stage release assets')
  const uploadStep = publish.indexOf('      - name: Create release')

  it('uploads the flat staging directory only — produced by the script, right before the upload', () => {
    expect(stageStep).toBeGreaterThan(-1)
    expect(stageStep).toBeLessThan(uploadStep)
    expect(publish.slice(uploadStep)).toContain('files: artifacts/stage/*')
  })

  it('gives the publish job what the staging script needs', () => {
    expect(publish.slice(0, stageStep)).toContain('run: npm ci')
    expect(publish.slice(stageStep, uploadStep)).toContain('node scripts/stage-release-assets.mjs artifacts')
  })

  it('derives the checksums from the staging directory — after staging, under the asset names', () => {
    const checksums = publish.indexOf('      - name: Generate checksums')
    const sign = publish.indexOf('      - name: Sign checksums (cosign)')
    expect(stageStep).toBeLessThan(checksums)
    expect(checksums).toBeLessThan(sign)
    expect(sign).toBeLessThan(uploadStep)
    // 路径就是资产名:下载后在同一个目录里 sha256sum -c 即可;zip(mac、office-kit)也算在内
    expect(publish.slice(checksums, sign)).toContain('cd artifacts/stage')
    expect(publish.slice(checksums, sign)).toContain('-name "*.zip"')
    expect(publish).not.toMatch(/artifacts\/SHA256SUMS/)
  })

  it('carries the mac zip from the build jobs: the updater installs from it', () => {
    expect(workflow).toContain('release-v*/*.zip')
  })

  it('no longer matches the same asset name from several build directories', () => {
    expect(workflow).not.toContain('artifacts/installer-*/**/latest*.yml')
    expect(workflow).not.toContain('artifacts/installer-*/**/*.blockmap')
    expect(workflow).not.toContain('artifacts/office-kit/*.zip')
  })

  it('checks every staged asset is on the release before the workflow may count as a success', () => {
    const verify = publish.indexOf('      - name: Verify release assets')
    expect(verify).toBeGreaterThan(uploadStep)
    expect(publish.slice(verify)).toContain('gh release view')
    expect(publish.slice(verify)).toContain('exit 1')
  })

  it('boots what it packaged: the dsh boot gate runs on the Windows unpacked build, after verify:dsh --dist and before the upload (batch221)', () => {
    const verify = workflow.indexOf('      - name: Verify packaged app (win)')
    const boot = workflow.indexOf('      - name: dsh boot gate (win)')
    const upload = workflow.indexOf('      - name: Upload artifacts')
    expect(verify).toBeGreaterThan(-1)
    expect(boot).toBeGreaterThan(verify)
    expect(boot).toBeLessThan(upload)
    expect(workflow.slice(boot, upload)).toContain('npm run verify:dsh:boot -- release-v11/win-unpacked')
  })

  // batch238:tag 只在四个平台都构建通过之后才打。以前在 prepare 里、构建之前就推——构建失败时远端上
  // 留着一个指向坏提交的 tag,重发前得先手工删掉(3.3.7-beta.12 前两次发版各留下一个)。
  it('pushes the tag only after every build passed: not in prepare, right before the release is created (batch238)', () => {
    const prepare = workflow.slice(workflow.indexOf('  prepare:'), workflow.indexOf('  quality:'))
    expect(prepare).not.toContain('git tag -a')
    expect(prepare).not.toContain('git push origin')
    const ensure = publish.indexOf('      - name: Ensure git tag exists')
    expect(ensure).toBeGreaterThan(publish.indexOf('      - name: Generate checksums'))
    expect(ensure).toBeLessThan(uploadStep)
    expect(publish.slice(ensure, uploadStep)).toContain('run: node scripts/ensure-release-tag.mjs')
    expect(publish.slice(ensure, uploadStep)).toContain('TAG: ${{ needs.prepare.outputs.tag }}')
  })

  it('the publish job (and so the tag) waits for the builds', () => {
    expect(publish.slice(0, publish.indexOf('    steps:'))).toContain('needs: [prepare, build]')
  })
})
