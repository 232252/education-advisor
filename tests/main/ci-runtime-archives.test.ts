// =============================================================
// batch 240 — 分支 CI 每个平台都真跑一遍 prepackage(运行时归档),并紧跟着再验一遍装配
//               (.github/workflows/ci.yml)
//
// 缺陷形态:prepackage(随包 Node、office 组件、两份运行时归档)与打包只在 release.yml 里跑;ci.yml 三平台
// 只跑到 verify:dsh(不带 --dist)。只在 POSIX 上走得到的分支(带可执行位的 st.mode、符号链接、路径分隔符)
// 本机的 Windows 照不出来,分支 CI 也不跑——要到发版才暴露,一次就是四个平台任务白跑一轮(约 10 分钟)
// (batch233:3.3.7-beta.12 第一次发版,Linux / macOS 三个任务死在 prepackage)。
//
// 契约:
//   - quality-gates 任务里,每个平台都有一步真跑 npm run prepackage,不带平台条件;
//   - 它排在其余门禁之后(不改变前面步骤看到的工作区),后面紧跟着再跑一遍 verify:dsh——干净检出上
//     被 SKIP 的「office-kit 清单在位」这时是真的。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const text = readFileSync(join(import.meta.dirname, '../../.github/workflows/ci.yml'), 'utf8')
const job = text.slice(text.indexOf('  quality-gates:'), text.indexOf('  performance-baseline:'))
const headers = [...job.matchAll(/^      - name: (.+)$/gm)]
const indexOf = (pattern: RegExp): number => headers.findIndex((match) => pattern.test(match[1]))
const bodyOf = (index: number): string => job.slice(headers[index]?.index ?? 0, headers[index + 1]?.index ?? job.length)

describe('ci.yml:运行时归档在分支 CI 上就真打一遍', () => {
  it('每个平台都有一步真跑 prepackage,不带平台条件', () => {
    const stage = indexOf(/Runtime archives \(prepackage\)/)
    expect(stage, '找不到 prepackage 这一步').toBeGreaterThanOrEqual(0)
    const body = bodyOf(stage)
    expect(body).toContain('run: npm run prepackage')
    expect(body.split('\n').slice(0, 5).join('\n')).not.toMatch(/^\s+if:/m)
  })

  it('它排在其余门禁之后,后面紧跟着再验一遍装配', () => {
    const stage = indexOf(/Runtime archives \(prepackage\)/)
    const eaa = indexOf(/eaa engine functional check/)
    const upload = indexOf(/Upload build artifacts/)
    expect(eaa).toBeGreaterThanOrEqual(0)
    expect(stage).toBeGreaterThan(eaa)
    expect(stage).toBeLessThan(upload)
    const reverify = bodyOf(stage + 1)
    expect(reverify).toContain('run: npm run verify:dsh')
    expect(reverify.split('\n').slice(0, 5).join('\n')).not.toMatch(/^\s+if:/m)
  })
})
