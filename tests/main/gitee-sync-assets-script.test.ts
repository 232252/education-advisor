// =============================================================
// batch 259 — scripts/gitee-sync-assets.mjs 的退出码
//
// 判定与取数在 scripts/lib/gitee-mirror-sync.mjs(另有用例);这里只钉入口的退出码:
// 2 = 接线不全(缺环境变量);1 = 读不到 Gitee 的现状;0 = 筛完。
// 离线只走得到「接线不全」那条路(其余都要联网),所以只钉这一条 + 脚本存在。
// =============================================================

import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const script = join(import.meta.dirname, '../../scripts/gitee-sync-assets.mjs')
/** 只带 PATH:别让本机环境里恰好同名的变量(TAG 之类)替用例把线接全 */
const run = (env: Record<string, string>) =>
  spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env } })

describe('gitee-sync-assets — 入口的退出码', () => {
  it('接线不全(缺环境变量):退出码 2,stderr 点名缺的变量', () => {
    expect(existsSync(script), 'scripts/gitee-sync-assets.mjs 不存在').toBe(true)
    const result = run({ GITEE_OWNER: 'go', GITEE_REPO: 'gr', GITEE_TOKEN: 'y' })
    expect(result.status).toBe(2)
    expect(result.stderr).toMatch(/TAG/)
    expect(result.stderr).toMatch(/GITHUB_ENV/)
    expect(result.stderr).not.toContain('gitee-secret')
  })
})
