// =============================================================
// batch 229 — 根的 sharp 跟着 @deepseek-ai/dsh-attachment-local 的精确钉点走
//
// 缺陷形态:sharp 在根里的范围是 ^0.35.5,而 dsh-attachment-local 把它精确钉在 0.35.5 ——
// 树里靠「恰好同版本」共用一份。0.35.6 一出,npm outdated 就提示可升;谁照着提示把根升上去
// (dependabot 每周就会开这种 PR),npm 就在 dsh-attachment-local 下面再装一份 0.35.5 连同它的
// 原生二进制:两份 sharp、两份 @img/sharp-* 都进产物(与 batch209 的 typebox 同型)。
// `npm update sharp` 倒是不会动它(有一方精确钉着,取不到共同可升的版本)—— 所以更隐蔽。
//
// 契约:根声明的是与 dsh-attachment-local **字面一致**的精确版本;锁文件里 sharp 只有一条;
// sharp 列在 dependabot 的 ignore 里。要升就等 dsh 把钉点挪走,两处一起动。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dependabotIgnoredNames } from '../../scripts/lib/vendor-pins.mjs'

const REPO = join(import.meta.dirname, '../..')
const read = (file: string) => readFileSync(join(REPO, file), 'utf8')

type Lock = { packages: Record<string, { dependencies?: Record<string, string> }> }
const OWNER = 'node_modules/@deepseek-ai/dsh-attachment-local'

/** 锁文件里记着的 dsh-attachment-local 对 sharp 的声明 */
function dshSharpSpec(lock: Lock): string | undefined {
  return lock.packages[OWNER]?.dependencies?.sharp
}

/** 锁文件里 sharp 的全部落点(正常只有 node_modules/sharp 一条;多出来的就是某个包自己装的那份) */
function sharpEntries(lock: Lock): string[] {
  return Object.keys(lock.packages).filter(
    (path) => path === 'node_modules/sharp' || path.endsWith('/node_modules/sharp'),
  )
}

/** 精确版本:不带 ^ ~ >= < = * 之类的前缀或范围 */
function isExactVersion(spec: string | undefined): boolean {
  return typeof spec === 'string' && /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(spec)
}

describe('sharp 跟着 dsh-attachment-local 的钉点', () => {
  const lock = JSON.parse(read('package-lock.json')) as Lock
  const pkg = JSON.parse(read('package.json')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const rootSharp = pkg.dependencies?.sharp ?? pkg.devDependencies?.sharp

  it('dshSharpSpec / sharpEntries 认得出声明与第二份副本', () => {
    const fake: Lock = {
      packages: {
        'node_modules/sharp': { version: '0.35.5' },
        [OWNER]: { dependencies: { sharp: '0.35.5' } },
        [`${OWNER}/node_modules/sharp`]: { version: '0.35.5' },
      },
    }
    expect(dshSharpSpec(fake)).toBe('0.35.5')
    expect(sharpEntries(fake)).toEqual(['node_modules/sharp', `${OWNER}/node_modules/sharp`])
    expect(dshSharpSpec({ packages: {} })).toBeUndefined()
    expect(isExactVersion('0.35.5')).toBe(true)
    expect(isExactVersion('^0.35.5')).toBe(false)
    expect(isExactVersion(undefined)).toBe(false)
  })

  it('根声明的 sharp 与 dsh-attachment-local 声明的字面一致,且是精确版本', () => {
    const theirs = dshSharpSpec(lock)
    expect(typeof theirs, 'dsh-attachment-local 不再声明 sharp 了?那这份契约可以撤掉').toBe('string')
    expect(isExactVersion(rootSharp), `根的 sharp 不是精确版本:${rootSharp}`).toBe(true)
    expect(rootSharp, '根的 sharp 与 dsh-attachment-local 的钉点不一致:两处一起动').toBe(theirs)
  })

  it('锁文件里 sharp 只有一份', () => {
    expect(sharpEntries(lock)).toEqual(['node_modules/sharp'])
  })

  it('sharp 在 dependabot 的 ignore 里(dependabot 只升根,升上去就是第二份原生副本)', () => {
    const ignored = dependabotIgnoredNames(read('.github/dependabot.yml'))
    expect([...ignored]).toContain('sharp')
  })
})
