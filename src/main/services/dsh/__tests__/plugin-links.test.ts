import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dshPluginLinkSpec } from '../im-url'
import { RETIRED_PROFILE_BUNDLES, resolveEaaPluginDirs } from '../plugin-install'
import {
  dropProfileBundles,
  materializeProfileLinks,
  packageModuleDir,
  profileLinksCurrent,
  readPluginPackageName,
  resolveDshProfileDir,
  resolvedModuleDir,
  sameDir,
  sameRealDir,
} from '../plugin-links'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function writePlugin(root: string, dirName: string, name: string): string {
  const dir = join(root, dirName)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '0.1.0' }))
  return dir
}

describe('plugin-links', () => {
  it('新建 profile 时写下官方层、link: 依赖和 node_modules 链接', () => {
    const root = tempDir('eaa-links-new-')
    const home = join(root, 'home')
    const imDir = writePlugin(root, 'dsh-im', '@xmanrui/dsh-im')
    const panelDir = writePlugin(
      join(root, 'dsh-im', 'integrations'),
      'eaa-panel',
      'eaa-dsh-im-panel',
    )

    materializeProfileLinks({
      home,
      profile: 'web',
      plugins: [{ dir: imDir }, { dir: panelDir }],
    })

    const profileDir = resolveDshProfileDir(home, 'web')
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.dependencies['@xmanrui/dsh-im']).toBe(dshPluginLinkSpec(imDir))
    expect(manifest.dependencies['eaa-dsh-im-panel']).toBe(dshPluginLinkSpec(panelDir))
    expect(manifest.dsh.profile.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@xmanrui/dsh-im',
      'eaa-dsh-im-panel',
    ])
    expect(existsSync(join(profileDir, 'cordis.patch.yml'))).toBe(true)
    expect(existsSync(join(profileDir, 'pnpm-workspace.yaml'))).toBe(false)
    expect(sameRealDir(resolvedModuleDir(profileDir, '@xmanrui/dsh-im') ?? '', imDir)).toBe(true)
    expect(sameRealDir(resolvedModuleDir(profileDir, 'eaa-dsh-im-panel') ?? '', panelDir)).toBe(
      true,
    )
    expect(
      profileLinksCurrent({ home, profile: 'web', plugins: [{ dir: imDir }, { dir: panelDir }] }),
    ).toBe(true)
  })

  // batch205 — moduleLinkPointsTo 拿 realpathSync(链接) 的规范化路径去比 resolve(plugin.dir)
  // 的未规范化路径:插件目录的任一祖先是符号链接时(macOS 的 /var → /private/var、
  // Windows 的 subst 盘 / junction),两边永远不相等 → profileLinksCurrent 恒为 false,
  // 每次启动都认为 profile 过期、拆掉重建 node_modules 链接(注释写的是「已就位的条目
  // 保持不动」)。CI 的 macOS job 在上面那条用例上就是因此红的。
  it('插件目录经由符号链接祖先寻址时仍判定为已就位', () => {
    const root = tempDir('eaa-links-via-link-')
    const imDir = writePlugin(join(root, 'real-plugins'), 'dsh-im', '@xmanrui/dsh-im')
    // junction:Windows 上不需要管理员权限的目录链接;POSIX 上就是普通目录符号链接
    const linkedRoot = join(root, 'linked-plugins')
    symlinkSync(join(root, 'real-plugins'), linkedRoot, 'junction')
    const viaLink = join(linkedRoot, 'dsh-im')
    // 前提:两条路径字符串确实不同,而且解析后的真实路径相同
    expect(sameDir(viaLink, imDir)).toBe(false)
    expect(sameRealDir(viaLink, imDir)).toBe(true)

    const home = join(root, 'home')
    const plugins = [{ dir: viaLink }]
    materializeProfileLinks({ home, profile: 'web', plugins })
    const profileDir = resolveDshProfileDir(home, 'web')
    expect(sameRealDir(resolvedModuleDir(profileDir, '@xmanrui/dsh-im') ?? '', viaLink)).toBe(true)
    expect(profileLinksCurrent({ home, profile: 'web', plugins })).toBe(true)
  })

  it('sameRealDir 对不存在的路径退回字符串比较,不抛错', () => {
    const root = tempDir('eaa-links-same-real-')
    const missing = join(root, 'not-there')
    expect(sameRealDir(missing, join(root, 'not-there'))).toBe(true)
    expect(sameRealDir(missing, join(root, 'other'))).toBe(false)
    expect(sameRealDir(root, join(root, '.'))).toBe(true)
  })

  it('stamp 目标缺失或链到旧路径时改写链接，不删官方层', () => {
    const root = tempDir('eaa-links-stale-')
    const home = join(root, 'home')
    const oldIm = writePlugin(root, 'old-im', '@xmanrui/dsh-im')
    const newIm = writePlugin(root, 'new-im', '@xmanrui/dsh-im')
    const tools = writePlugin(root, 'eaa-tools', '@education-advisor/eaa-tools')
    const vendorTools = writePlugin(root, 'vendor-tools', '@education-advisor/eaa-tools')

    materializeProfileLinks({
      home,
      profile: 'web',
      plugins: [{ dir: oldIm }, { dir: vendorTools }],
    })
    const profileDir = resolveDshProfileDir(home, 'web')
    expect(
      profileLinksCurrent({ home, profile: 'web', plugins: [{ dir: newIm }, { dir: tools }] }),
    ).toBe(false)

    materializeProfileLinks({
      home,
      profile: 'web',
      plugins: [{ dir: newIm }, { dir: tools }],
    })

    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.dependencies['@xmanrui/dsh-im']).toBe(dshPluginLinkSpec(newIm))
    expect(manifest.dependencies['@education-advisor/eaa-tools']).toBe(dshPluginLinkSpec(tools))
    expect(manifest.dsh.profile.bundles[0]).toBe('@deepseek-ai/dsh-base')
    expect(sameRealDir(packageModuleDir(profileDir, '@xmanrui/dsh-im'), newIm)).toBe(true)
    expect(sameRealDir(packageModuleDir(profileDir, '@education-advisor/eaa-tools'), tools)).toBe(
      true,
    )
    expect(
      profileLinksCurrent({ home, profile: 'web', plugins: [{ dir: newIm }, { dir: tools }] }),
    ).toBe(true)
  })

  it('只有 stamp、没有 package.json 链接时不算就位', () => {
    const root = tempDir('eaa-links-stamp-only-')
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'eaa-dsh-im.stamp'), '5.10.0+panel1\n')
    const imDir = writePlugin(root, 'dsh-im', '@xmanrui/dsh-im')
    expect(profileLinksCurrent({ home, profile: 'web', plugins: [{ dir: imDir }] })).toBe(false)
    expect(readPluginPackageName(imDir)).toBe('@xmanrui/dsh-im')
  })

  it('拆掉不再使用的空模型包，官方层和教育工具还在', () => {
    const root = tempDir('eaa-links-drop-')
    const home = join(root, 'home')
    const tools = writePlugin(root, 'eaa-tools', '@education-advisor/eaa-tools')
    const retired = writePlugin(root, 'eaa-llm-providers', '@education-advisor/eaa-llm-providers')
    materializeProfileLinks({
      home,
      profile: 'sdk',
      plugins: [{ dir: tools }, { dir: retired }],
    })
    const profileDir = resolveDshProfileDir(home, 'sdk')
    dropProfileBundles(profileDir, RETIRED_PROFILE_BUNDLES)
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.dependencies['@education-advisor/eaa-llm-providers']).toBeUndefined()
    expect(manifest.dsh.profile.bundles).not.toContain('@education-advisor/eaa-llm-providers')
    expect(manifest.dsh.profile.bundles).toContain('@deepseek-ai/dsh-base')
    expect(manifest.dsh.profile.bundles).toContain('@education-advisor/eaa-tools')
    expect(resolvedModuleDir(profileDir, '@education-advisor/eaa-llm-providers')).toBeNull()
    expect(
      sameRealDir(resolvedModuleDir(profileDir, '@education-advisor/eaa-tools') ?? '', tools),
    ).toBe(true)
    const found = resolveEaaPluginDirs(tools)
    expect(found.some((dir) => dir.includes('eaa-llm-providers'))).toBe(false)
    expect(found).toContain(tools)
  })
})
