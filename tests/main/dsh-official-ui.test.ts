// =============================================================
// batch 222 — 连接中心宿主瘦身:官方界面包按模式不随包,只留 IM 面板真正用到的
//
// 缺陷形态:runtimeArchivePackages 把锁里全部 @deepseek-ai/* 都打进运行时归档,
// docs/DSH_CORE_RUNTIME.md §3.2 写明「必去」的 60 个 dsh-client-ui-* 一个不少地随包
// (rc.1 里 26.9 MiB;rc.5 涨得更多,把归档顶出 230 MB 预算)。面板真正用到的只有
// IM 插件与 eaa-panel 声明的 client inject 的依赖闭包 —— 9 个,2.4 MiB。
//
// 规则(install-layout):
//   - 带 OFFICIAL_UI_PREFIX 的包不随包,除非在 IM_PANEL_SEEDS 的依赖闭包里(「宿主例外」);
//   - 归档里没有的界面包,web profile 里对应的行必须停用;浏览器那一半落在这些包里的宿主行
//     (dsh-message-quotes → ui-chat 这种)连坐;启动器 / web 宿主 / 前端外壳永不连坐;
//   - 行 id 在打包时从 web profile 的 bundle(dsh-base + dsh-web-app)的 patch 文件里取,
//     写进清单的 uiRowsDisabled,宿主启动时据此生成 --patch。
//
// 两份名单钉死在真实锁上:dsh 升级改了闭包或行 id,这里先红,重新跑过
// npm run verify:dsh:boot(含真实浏览器里的面板探针)再更新名单。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  IM_PANEL_SEEDS,
  NEVER_UI_DISABLED,
  OFFICIAL_UI_PREFIX,
  indexLock,
  officialUiNotShipped,
  runtimeArchivePackages,
  uiRowsDisabledByArchive,
  webHostUiClosure,
  webProfileBundles,
} from '../../scripts/lib/install-layout.mjs'

const root = join(import.meta.dirname, '../..')
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const short = (name: string) => name.slice('@deepseek-ai/'.length)

/** 宿主例外:IM 面板声明的 client inject 的依赖闭包里、真实存在的界面包(2026-11-29 对着 0.2.2-rc.1 量出来的;rc.5 上闭包未变) */
const HOST_UI_EXCEPTIONS = [
  'dsh-client-ui-context-menu',
  'dsh-client-ui-conversation',
  'dsh-client-ui-layout',
  'dsh-client-ui-renderer',
  'dsh-client-ui-session',
  'dsh-client-ui-settings',
  'dsh-client-ui-sidebar',
  'dsh-client-ui-theme',
  'dsh-client-ui-workspace',
]

/**
 * 归档里不再有界面包之后,web profile 里要停用的行(0.2.2-rc.5 的 dsh-base + dsh-web-app)。
 * 在真实浏览器里验证过(rc.1 上 48 行 / 51 个包,rc.5 上 50 行 / 53 个包,各验证一次):
 * 停掉这些行、拿掉这些包,连接中心 18 步(初屏 / 手动接入 / 扫码 / 14 个频道 / 设置页)的
 * 页面文字与完整运行时逐步一致、零报错。rc.5 新增的两行:ui-account-notifications、ui-agent-team。
 */
const ROWS_DISABLED = [
  'directory-picker',
  'entry-customization',
  'message-quotes',
  'session-log-download',
  'ui-account-notifications',
  'ui-agent-preset',
  'ui-agent-team',
  'ui-approval',
  'ui-attachment',
  'ui-brand-official',
  'ui-chat',
  'ui-commands',
  'ui-cordis',
  'ui-deliverables',
  'ui-file-actions',
  'ui-file-drag',
  'ui-goal',
  'ui-input-trigger',
  'ui-jobs',
  'ui-message-feedback',
  'ui-model-selection',
  'ui-open-in-app',
  'ui-permission',
  'ui-plan',
  'ui-plugin-manager',
  'ui-reference',
  'ui-schedule',
  'ui-secret-mask',
  'ui-settings-account',
  'ui-settings-agent-loop',
  'ui-settings-general',
  'ui-settings-models',
  'ui-settings-plugin-inventory',
  'ui-settings-plugins',
  'ui-settings-session-log',
  'ui-settings-shell',
  'ui-settings-subagent',
  'ui-settings-web-search',
  'ui-shortcuts',
  'ui-sidebar-browser',
  'ui-sidebar-documentpreview',
  'ui-sidebar-files',
  'ui-sidebar-right',
  'ui-sidebar-terminal',
  'ui-skill',
  'ui-subagent',
  'ui-tool',
  'ui-trajectory',
  'ui-user-questions',
  'ui-workflow-run',
]

describe('official UI packages: pattern rule with host exceptions', () => {
  it('IM 面板的依赖闭包只沿 client inject 与官方包的依赖声明走;插件自己的宿主依赖不算', () => {
    const fakeLock = {
      packages: {
        '': {},
        'node_modules/@deepseek-ai/dsh': { dependencies: { '@deepseek-ai/dsh-web-app': '*' } },
        'node_modules/@deepseek-ai/dsh-web-app': {
          dependencies: {
            '@deepseek-ai/dsh-client-ui-layout': '*',
            '@deepseek-ai/dsh-client-ui-chat': '*',
            '@deepseek-ai/dsh-message-quotes': '*',
          },
        },
        'node_modules/@deepseek-ai/dsh-web-frontend': { dependencies: { '@deepseek-ai/dsh-client-ui-chat': '*' } },
        'node_modules/@deepseek-ai/dsh-client-ui-layout': { dependencies: { '@deepseek-ai/dsh-client-ui-theme': '*' } },
        'node_modules/@deepseek-ai/dsh-client-ui-theme': {},
        'node_modules/@deepseek-ai/dsh-client-ui-sidebar': {
          peerDependencies: { '@deepseek-ai/dsh-client-ui-layout': '*' },
        },
        'node_modules/@deepseek-ai/dsh-client-ui-chat': {},
        'node_modules/@deepseek-ai/dsh-message-quotes': { dependencies: { '@deepseek-ai/dsh-client-ui-chat': '*' } },
        'node_modules/@deepseek-ai/dsh-client-ui-renderer': {},
        'node_modules/@xmanrui/dsh-im': {},
        'node_modules/eaa-dsh-im-panel': {},
      },
    }
    const packages: Record<string, Record<string, unknown>> = {
      '@xmanrui/dsh-im': {
        dependencies: { 'some-host-dep': '*' },
        dsh: { client: { inject: ['@deepseek-ai/dsh-client-ui-sidebar'] } },
      },
      'eaa-dsh-im-panel': {
        dsh: { client: { inject: ['@xmanrui/dsh-im', '@deepseek-ai/dsh-client-ui-layout'] } },
      },
      // 官方包自己也能用 client inject 声明浏览器侧的依赖
      '@deepseek-ai/dsh-client-ui-theme': { dsh: { client: { inject: ['@deepseek-ai/dsh-client-ui-renderer'] } } },
      '@deepseek-ai/dsh-client-ui-renderer': {},
    }
    const readPackage = (name: string) => packages[name]
    const closure = webHostUiClosure(fakeLock, readPackage)
    for (const name of [
      ...IM_PANEL_SEEDS,
      '@deepseek-ai/dsh-client-ui-sidebar',
      '@deepseek-ai/dsh-client-ui-layout',
      '@deepseek-ai/dsh-client-ui-theme',
      '@deepseek-ai/dsh-client-ui-renderer',
    ]) {
      expect(closure.has(name), name).toBe(true)
    }
    expect(closure.has('some-host-dep')).toBe(false) // 插件的宿主依赖与界面无关
    expect(closure.has('@deepseek-ai/dsh-client-ui-chat')).toBe(false)

    const gone = officialUiNotShipped(fakeLock, readPackage)
    expect([...gone]).toEqual(['@deepseek-ai/dsh-client-ui-chat'])

    const archive = runtimeArchivePackages(fakeLock, readPackage)
    expect(archive.has('@deepseek-ai/dsh-client-ui-chat')).toBe(false)
    expect(archive.has('@deepseek-ai/dsh-client-ui-layout')).toBe(true)
    // 连坐只停行、不裁包:宿主包还在归档里
    expect(archive.has('@deepseek-ai/dsh-message-quotes')).toBe(true)
    // 壳与宿主虽然依赖被裁的包,仍然随包
    for (const name of NEVER_UI_DISABLED) expect(archive.has(name), name).toBe(true)
  })

  it('停用的行 = web profile 的 bundle 里,名字落在「不随包 ∪ 连坐」上的行;!!js 标签照常解析;预设树里的行不算', () => {
    const fakeLock = {
      packages: {
        '': {},
        'node_modules/@deepseek-ai/dsh': { dependencies: { '@deepseek-ai/dsh-web-app': '*' } },
        'node_modules/@deepseek-ai/dsh-web-app': {
          dependencies: {
            '@deepseek-ai/dsh-client-ui-layout': '*',
            '@deepseek-ai/dsh-client-ui-chat': '*',
            '@deepseek-ai/dsh-message-quotes': '*',
            '@deepseek-ai/dsh-web-frontend': '*',
          },
          dsh: { bundle: { patch: ['./cordis.patch.yml'] } },
        },
        'node_modules/@deepseek-ai/dsh-web-frontend': { dependencies: { '@deepseek-ai/dsh-client-ui-chat': '*' } },
        'node_modules/@deepseek-ai/dsh-client-ui-layout': {},
        'node_modules/@deepseek-ai/dsh-client-ui-chat': {},
        'node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser': {},
        'node_modules/@deepseek-ai/dsh-message-quotes': { dependencies: { '@deepseek-ai/dsh-client-ui-chat': '*' } },
        // 不在 web profile 的可选项束:它的行不在 web profile 里,不去停
        'node_modules/@deepseek-ai/dsh-optional-bundle': {
          dependencies: { '@deepseek-ai/dsh-client-ui-chat': '*' },
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        },
        'node_modules/@xmanrui/dsh-im': {},
        'node_modules/eaa-dsh-im-panel': {},
      },
    }
    const packages: Record<string, Record<string, unknown>> = {
      '@deepseek-ai/dsh-web-app': fakeLock.packages['node_modules/@deepseek-ai/dsh-web-app'],
      '@deepseek-ai/dsh-optional-bundle': fakeLock.packages['node_modules/@deepseek-ai/dsh-optional-bundle'],
      '@xmanrui/dsh-im': { dsh: { client: { inject: ['@deepseek-ai/dsh-client-ui-layout'] } } },
      'eaa-dsh-im-panel': { dsh: { client: { inject: ['@xmanrui/dsh-im'] } } },
    }
    const patches: Record<string, string> = {
      '@deepseek-ai/dsh-web-app': [
        "# the browser roster",
        '- id: web-runtime',
        '  name: "@deepseek-ai/dsh-web-app"',
        '  config:',
        '    openBrowser: !!js ctx.webStartup.openBrowser',
        '- insert:',
        '    - id: ui-layout',
        "      name: '@deepseek-ai/dsh-client-ui-layout'",
        '    - id: ui-chat',
        '      name: "@deepseek-ai/dsh-client-ui-chat"',
        '    - id: ui-sidebar-browser',
        "      name: '@deepseek-ai/dsh-client-ui-sidebar-browser'",
        "      disabled: !!js \"ctx.get('profileContext')?.name !== 'desktop'\"",
        '- id: message-quotes',
        "  name: '@deepseek-ai/dsh-message-quotes'",
        // 预设树里的同名行不在 --patch 能改的那一层,不该被停用
        '- insert:',
        '    - id: preset-x',
        "      name: '@deepseek-ai/dsh-agent-preset'",
        '      config:',
        '        plugins:',
        '          - id: ui-chat',
        "            name: '@deepseek-ai/dsh-client-ui-chat'",
      ].join('\n'),
      '@deepseek-ai/dsh-optional-bundle': "- id: optional-row\n  name: '@deepseek-ai/dsh-client-ui-chat'\n",
    }
    const readers = {
      readPackage: (name: string) => packages[name],
      readPatch: (name: string, file: string) => (patches[name] && file === './cordis.patch.yml' ? patches[name] : ''),
    }
    // 默认只看 web profile 的 bundle(dsh-base + dsh-web-app):可选项束的行不在名单里
    expect(uiRowsDisabledByArchive(fakeLock, readers)).toEqual(['message-quotes', 'ui-chat', 'ui-sidebar-browser'])
    // 显式指定 bundle 时照指定的来
    expect(uiRowsDisabledByArchive(fakeLock, { ...readers, bundles: ['@deepseek-ai/dsh-optional-bundle'] })).toEqual([
      'optional-row',
    ])
  })
})

describe('pinned against the installed dsh (0.2.2-rc.5)', () => {
  it('web profile 由 dsh-base + dsh-web-app 组成,两者都在归档里', () => {
    const bundles = webProfileBundles(root)
    expect(bundles).toEqual(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    const archive = runtimeArchivePackages(lock)
    for (const name of bundles) expect(archive.has(name), name).toBe(true)
  })

  it('宿主例外就是 IM 面板依赖闭包里真实存在的那 9 个界面包', () => {
    const by = indexLock(lock)
    const closure = webHostUiClosure(lock)
    const keptUi = [...closure].filter((name) => name.startsWith(OFFICIAL_UI_PREFIX) && by.has(name)).sort()
    expect(keptUi.map(short)).toEqual(HOST_UI_EXCEPTIONS)
    for (const name of IM_PANEL_SEEDS) expect(closure.has(name), name).toBe(true)
  })

  it('其余 53 个界面包全部不随包;归档里的界面包只剩例外', () => {
    const gone = officialUiNotShipped(lock)
    const archive = runtimeArchivePackages(lock)
    const uiInArchive = [...archive].filter((name) => name.startsWith(OFFICIAL_UI_PREFIX))
    expect(uiInArchive.map(short).sort()).toEqual(HOST_UI_EXCEPTIONS)
    expect(gone.size).toBe(53)
    for (const name of gone) expect(archive.has(name), name).toBe(false)
    for (const name of HOST_UI_EXCEPTIONS) expect(archive.has(`@deepseek-ai/${name}`), name).toBe(true)
  })

  it('要停用的行,与在真实浏览器里验证过的那份一致', () => {
    expect(uiRowsDisabledByArchive(lock)).toEqual(ROWS_DISABLED)
    // 名单里不能混进壳与宿主自己的行(它们依赖被裁的包,但必须留着)
    for (const row of ['web-runtime', 'webserver', 'modules', 'connection', 'ui-layout', 'ui-sidebar', 'ui-theme', 'ui-settings']) {
      expect(ROWS_DISABLED, row).not.toContain(row)
    }
  })

  it('留下的界面包没有一个依赖被裁掉的(否则浏览器会去加载不存在的模块)', () => {
    const gone = officialUiNotShipped(lock)
    const by = indexLock(lock)
    const kept = [...webHostUiClosure(lock)].filter((name) => name.startsWith(OFFICIAL_UI_PREFIX) && by.has(name))
    expect(kept.length).toBeGreaterThan(0)
    expect(gone.size).toBeGreaterThan(0)
    for (const name of kept) {
      const meta = (by.get(name) ?? {}) as Record<string, unknown>
      const pkg = JSON.parse(
        readFileSync(join(root, 'node_modules', ...name.split('/'), 'package.json'), 'utf8'),
      ) as Record<string, unknown>
      const inject = ((pkg.dsh as { client?: { inject?: string[] } } | undefined)?.client?.inject ?? []) as string[]
      const deps = new Set([
        ...Object.keys((meta.dependencies as Record<string, string> | undefined) ?? {}),
        ...Object.keys((meta.peerDependencies as Record<string, string> | undefined) ?? {}),
        ...inject,
      ])
      for (const dep of deps) expect(gone.has(dep), `${name} → ${dep}`).toBe(false)
    }
  })
})
