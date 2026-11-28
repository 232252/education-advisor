// =============================================================
// batch 214 — dsh 家族的 pin 只在一处对齐(scripts/lib/dsh-pins.mjs)
//
// 缺陷形态:@deepseek-ai/dsh-* 是一组用精确 peer 版本互相钉死的包(锁文件里三百多个同版本)。
// dependabot 不懂「整组」:它给四个直接依赖各开一个 PR,每个都在 npm ci 就倒下
// (peer @deepseek-ai/dsh-commands@"0.2.2-rc.1" 与根里的 rc.5 冲突,#65–#68 四个 PR 全是这样),
// 而真要升级,规程是四个 pin + allowScripts 的版本键 + dsh-version.ts 的兜底值一起改
// (docs/DEVELOPMENT.md「dsh 小升级实操」)。此前没有任何检查守着「这几处是同一个版本」。
//
// 契约:
//   - dshPinMismatches:四个直接依赖必须是同一个精确版本,范围写法(^ / ~)一律算不一致;
//   - allowScriptVersions:npm 的安装脚本白名单(allowScripts)里某个包的版本键;
//   - 仓库现状:四个 pin 一致、与白名单版本键一致、与 dsh-version.ts 的兜底值一致,
//     四个都在 dependabot 的 ignore 里。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DSH_DIRECT, allowScriptVersions, dshDirectPins, dshPinMismatches } from '../../scripts/lib/dsh-pins.mjs'
import { dependabotIgnoredNames } from '../../scripts/lib/vendor-pins.mjs'

const REPO = join(import.meta.dirname, '../..')
const read = (file: string) => readFileSync(join(REPO, file), 'utf8')
const pkg = JSON.parse(read('package.json')) as Record<string, any>

const family = (version: string) => Object.fromEntries(DSH_DIRECT.map((name) => [name, version]))

describe('dshPinMismatches', () => {
  it('is empty when every direct dsh dep is pinned to the same exact version', () => {
    expect(dshPinMismatches({ dependencies: family('0.2.2-rc.5') })).toEqual([])
  })

  it('names the odd one out — a range counts as odd, the family peer-pins exact versions', () => {
    const dependencies = { ...family('0.2.2-rc.1'), '@deepseek-ai/dsh-sdk-client': '^0.2.2-rc.1', '@deepseek-ai/dsh-session': '0.2.2-rc.5' }
    expect(dshPinMismatches({ dependencies })).toEqual([
      { name: '@deepseek-ai/dsh-sdk-client', version: '^0.2.2-rc.1', expected: '0.2.2-rc.1' },
      { name: '@deepseek-ai/dsh-session', version: '0.2.2-rc.5', expected: '0.2.2-rc.1' },
    ])
  })

  it('reports a member that is not declared at all', () => {
    const { '@deepseek-ai/dsh-llm': _gone, ...dependencies } = family('0.2.2-rc.1')
    expect(dshPinMismatches({ dependencies })).toEqual([{ name: '@deepseek-ai/dsh-llm', version: undefined, expected: '0.2.2-rc.1' }])
  })
})

describe('allowScriptVersions', () => {
  it('reads the version keys of one package out of npm’s install-script allowlist', () => {
    const allowScripts = { 'electron@45.5.0': true, '@deepseek-ai/dsh-subprocess-local@0.2.2-rc.1': true, '@deepseek-ai/dsh-subprocess-local@0.2.2-rc.5': false }
    expect(allowScriptVersions({ allowScripts }, '@deepseek-ai/dsh-subprocess-local')).toEqual(['0.2.2-rc.1', '0.2.2-rc.5'])
    expect(allowScriptVersions({}, '@deepseek-ai/dsh-subprocess-local')).toEqual([])
  })
})

describe('the repository', () => {
  it('pins the four direct dsh deps to one exact version', () => {
    expect(DSH_DIRECT).toHaveLength(4)
    expect(dshPinMismatches(pkg)).toEqual([])
  })

  it('keys the install-script allowlist entry for dsh-subprocess-local by that same version', () => {
    // 版本键没跟着改,安装脚本就被 npm 的白名单挡住 —— 症状是运行时缺原生件,不是一句清楚的报错
    expect(allowScriptVersions(pkg, '@deepseek-ai/dsh-subprocess-local')).toEqual([dshDirectPins(pkg)[0].version])
  })

  it('states that same version as the fallback in dsh-version.ts', () => {
    expect(read('src/main/services/dsh/dsh-version.ts')).toContain(`FALLBACK_VERSION = '${dshDirectPins(pkg)[0].version}'`)
  })

  it('keeps all four on dependabot’s ignore list — it bumps them one at a time, and each PR fails at npm ci', () => {
    const ignored = dependabotIgnoredNames(read('.github/dependabot.yml'))
    expect(DSH_DIRECT.filter((name) => !ignored.has(name))).toEqual([])
  })
})
