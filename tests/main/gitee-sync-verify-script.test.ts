// =============================================================
// batch 256 — scripts/gitee-sync-verify.mjs 的退出码
//
// 判定与取数在 scripts/lib/gitee-mirror-sync.mjs(另有用例);这里只钉入口的退出码,
// 工作流靠它决定 job 红不绿:2 = 接线不全;0 = 齐全;1 = 缺附件或核对不了。
// 离线只走得到「接线不全」这条路(其余都要联网),所以只钉这一条 + 脚本存在。
// =============================================================

import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const script = join(import.meta.dirname, '../../scripts/gitee-sync-verify.mjs')
/** 只带 PATH:别让本机环境里恰好同名的变量(TAG 之类)替用例把线接全 */
const run = (env: Record<string, string>) =>
  spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' , ...env } })

describe('gitee-sync-verify — 入口的退出码', () => {
  it('接线不全(缺环境变量):退出码 2,stderr 点名缺的变量', () => {
    expect(existsSync(script), 'scripts/gitee-sync-verify.mjs 不存在').toBe(true)
    const result = run({ GITHUB_REPOSITORY: 'o/r', GITEE_OWNER: 'go', GITEE_REPO: 'gr', GH_TOKEN: 'x', GITEE_TOKEN: 'y' })
    expect(result.status).toBe(2)
    expect(result.stderr).toMatch(/TAG/)
    // 报错里不带凭证
    expect(result.stderr).not.toContain('gitee-secret')
  })
})
