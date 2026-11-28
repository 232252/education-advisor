// =============================================================
// batch 209 — vendored pi-ai 与应用共用同一份依赖(scripts/lib/vendor-pins.mjs)
//
// 缺陷形态:vendor/pi-ai 声明的依赖由 npm 单独解析。根 package.json 的 typebox 被升到 ^1.4.7
// 之后(vendor 钉的是 1.4.3),npm 在 vendor/pi-ai/node_modules 下又装了一份;打包后两份都进
// app.asar。文档写着「字面一致」「共用应用树」,却没有任何检查。
//
// 契约:
//   - 四个 SDK 在根与 vendor 两处字面一致,不一致时给出两边各自的声明;
//   - 锁文件里 vendor 自己 node_modules 下的运行时依赖要为空(dev 依赖不算);
//   - app.asar 头里,pi-ai 下嵌套的包中不得有「成组钉死」的依赖(pi-ai 在用自己的一份);
//     同名不同版本的嵌套是打包器的正常布局,不算;
//   - 最后两例直接读仓库现状:现状不满足就红,修好才绿。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  asarCoPinnedNested,
  asarNestedPackages,
  coPinnedWithVendor,
  dependabotIgnoredNames,
  nestedRuntimeDeps,
  sdkPinMismatches,
} from '../../scripts/lib/vendor-pins.mjs'

const REPO = join(import.meta.dirname, '../..')
const readJson = (file: string) => JSON.parse(readFileSync(join(REPO, file), 'utf8'))

describe('sdkPinMismatches', () => {
  const vendor = { dependencies: { '@google/genai': '2.31.0', '@anthropic-ai/sdk': '1.3.0' } }

  it('is empty when both sides declare the same string', () => {
    const root = { dependencies: { '@google/genai': '2.31.0' }, devDependencies: { '@anthropic-ai/sdk': '1.3.0' } }
    expect(sdkPinMismatches(root, vendor, ['@google/genai', '@anthropic-ai/sdk'])).toEqual([])
  })

  it('reports a root-only bump with both declared strings', () => {
    const root = { dependencies: { '@google/genai': '3.6.1', '@anthropic-ai/sdk': '1.3.0' } }
    expect(sdkPinMismatches(root, vendor, ['@google/genai', '@anthropic-ai/sdk'])).toEqual([
      { name: '@google/genai', root: '3.6.1', vendor: '2.31.0', reason: '两边声明不一致' },
    ])
  })

  it('says which side is missing a declaration', () => {
    expect(sdkPinMismatches({ dependencies: {} }, vendor, ['@anthropic-ai/sdk'])).toEqual([
      { name: '@anthropic-ai/sdk', root: null, vendor: '1.3.0', reason: '根 package.json 没声明' },
    ])
    expect(sdkPinMismatches({ dependencies: { '@smithy/node-http-handler': '4.13.0' } }, {}, ['@smithy/node-http-handler'])).toEqual([
      { name: '@smithy/node-http-handler', root: '4.13.0', vendor: null, reason: 'vendor/pi-ai 没声明' },
    ])
    expect(sdkPinMismatches({}, {}, ['@aws-sdk/client-bedrock-runtime'])).toEqual([
      { name: '@aws-sdk/client-bedrock-runtime', root: null, vendor: null, reason: '两边都没声明' },
    ])
  })

  it('the four SDKs are declared identically in the repo right now', () => {
    expect(sdkPinMismatches(readJson('package.json'), readJson('vendor/pi-ai/package.json'))).toEqual([])
  })
})

describe('nestedRuntimeDeps', () => {
  it('lists only the runtime copies npm installed for the vendor itself', () => {
    const lock = {
      packages: {
        'vendor/pi-ai/node_modules/vitest': { version: '4.1.11', dev: true },
        'vendor/pi-ai/node_modules/@types/node': { version: '22.19.19', dev: true },
        'vendor/pi-ai/node_modules/typebox': { version: '1.4.3' },
        'node_modules/typebox': { version: '1.4.7' },
      },
    }
    expect(nestedRuntimeDeps(lock)).toEqual([{ name: 'typebox', version: '1.4.3' }])
  })

  it('is empty when the vendor shares the app tree, and when the lock has no such section', () => {
    expect(nestedRuntimeDeps({ packages: { 'vendor/pi-ai/node_modules/vitest': { version: '4.1.11', dev: true } } })).toEqual([])
    expect(nestedRuntimeDeps({ packages: {} })).toEqual([])
    expect(nestedRuntimeDeps({})).toEqual([])
  })

  it('the repo lockfile has no runtime copy under vendor/pi-ai right now', () => {
    expect(nestedRuntimeDeps(readJson('package-lock.json'))).toEqual([])
  })
})

describe('dependabot ignore keeps co-pinned dependencies out of root-only PRs', () => {
  it('coPinnedWithVendor is what both manifests declare at runtime (vendor devDependencies do not count)', () => {
    const root = { dependencies: { typebox: '^1.4.7', openai: '7.41.0' } }
    const vendor = { dependencies: { typebox: '1.4.7', '@google/genai': '2.31.0' }, devDependencies: { openai: '7.41.0' } }
    expect(coPinnedWithVendor(root, vendor)).toEqual(['typebox'])
  })

  it('dependabotIgnoredNames reads quoted and bare names, ignoring comments', () => {
    const yaml = [
      'ignore:',
      '      - dependency-name: "electron"',
      '        update-types: ["version-update:semver-major"]',
      "      - dependency-name: 'react'",
      '      - dependency-name: typebox   # co-pinned',
      '    groups:',
    ].join('\n')
    expect([...dependabotIgnoredNames(yaml)]).toEqual(['electron', 'react', 'typebox'])
    expect(dependabotIgnoredNames('')).toEqual(new Set())
  })

  it('every dependency both manifests declare is on dependabot’s ignore list', () => {
    const ignored = dependabotIgnoredNames(readFileSync(join(REPO, '.github/dependabot.yml'), 'utf8'))
    const coPinned = coPinnedWithVendor(readJson('package.json'), readJson('vendor/pi-ai/package.json'))
    expect(coPinned.length).toBeGreaterThanOrEqual(4)
    expect(
      coPinned.filter((name) => !ignored.has(name)),
      '这些依赖与 vendor/pi-ai 成组钉死,dependabot 只升根会让 pi-ai 自己再装一份:请加进 .github/dependabot.yml 的 ignore',
    ).toEqual([])
  })
})

describe('asar nested packages', () => {
  // 打包器把链接进来的 pi-ai 落成 node_modules/@earendil-works/pi-ai;下面按需就近放置它的依赖
  const header = {
    files: {
      vendor: {
        files: {
          'pi-ai': {
            files: {
              dist: { files: { 'index.js': { size: 10 } } },
              node_modules: {
                files: {
                  typebox: { files: { 'package.json': { size: 10 } } },
                  'https-proxy-agent': { files: { 'package.json': { size: 10 } } },
                  '@earendil-works': { files: { 'pi-telemetry': { files: { 'package.json': { size: 10 } } } } },
                  empty: { files: {} },
                },
              },
            },
          },
        },
      },
      node_modules: {
        files: {
          '@earendil-works': { files: { 'pi-ai': { link: '../../vendor/pi-ai' } } },
          typebox: { files: { 'package.json': { size: 10 } } },
        },
      },
    },
  }

  it('lists the packages nested under a package dir, following a link to the real directory', () => {
    expect(asarNestedPackages(header, 'node_modules/@earendil-works/pi-ai')).toEqual([
      '@earendil-works/pi-telemetry',
      'empty',
      'https-proxy-agent',
      'typebox',
    ])
    // 根上的 typebox 不在某个包的 node_modules 下面,不会被数进来
    expect(asarNestedPackages(header, 'node_modules/typebox')).toEqual([])
  })

  it('is empty when the dir has no nested node_modules or does not exist', () => {
    const bare = { files: { node_modules: { files: { a: { files: { 'package.json': { size: 10 } } } } } } }
    expect(asarNestedPackages(bare, 'node_modules/a')).toEqual([])
    expect(asarNestedPackages(bare, 'node_modules/missing')).toEqual([])
  })

  it('flags only co-pinned packages that pi-ai has its own copy of — same-name nesting is normal', () => {
    const root = { dependencies: { typebox: '^1.4.7', '@google/genai': '2.31.0' } }
    const vendor = {
      dependencies: { typebox: '1.4.7', '@google/genai': '2.31.0', 'https-proxy-agent': '9.1.0', '@earendil-works/pi-telemetry': '^1.3.0' },
    }
    // 嵌套的 https-proxy-agent / pi-telemetry 根不声明:不是成组钉死,pi-ai 自己带一份是正常布局
    expect(asarCoPinnedNested(header, root, vendor, 'node_modules/@earendil-works/pi-ai')).toEqual(['typebox'])
    // 没有任何成组钉死的依赖被嵌套 → 空
    const clean = { files: { node_modules: { files: { '@earendil-works': { files: { 'pi-ai': { files: {} } } } } } } }
    expect(asarCoPinnedNested(clean, root, vendor, 'node_modules/@earendil-works/pi-ai')).toEqual([])
  })
})
