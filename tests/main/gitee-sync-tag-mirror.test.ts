// =============================================================
// batch 210 — 发布同步到 Gitee 时,Release 的 tag 指错提交
//               (.github/workflows/gitee-sync.yml)
//
// 缺陷形态:gitee-sync 用 Gitee API 建 Release 时只给 tag 名(target_commitish 写的是 main)。
// Gitee 上如果还没有这个 tag,就把它打在默认分支当前的头提交上 —— 而 gitee 的 main 比主线
// 落后几百个提交,于是 v3.3.4 … v3.3.7-beta.8 九个 tag 全指到了同一个旧提交:国内用户按 tag
// 下载源码拿到的是错的代码(安装包附件不受影响)。
//
// 契约(workflow 的步骤顺序与内容):
//   - 建 Release 之前,先把 GitHub 上的 tag 原样推到 Gitee(已有错标的也被纠正);
//     推之前要有完整历史(checkout 不限深度);
//   - 凭证走 credential.helper,不拼进 URL;
//   - 附件传完之后校验 Gitee 上的 tag 与 GitHub 指向同一个提交,不一致就让 job 失败
//     (放在最后:校验失败不应拦住附件同步)。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const text = readFileSync(join(import.meta.dirname, '../../.github/workflows/gitee-sync.yml'), 'utf8')
/** 步骤名按出现顺序;以及每个步骤的正文(到下一个步骤头为止) */
const headers = [...text.matchAll(/^      - name: (.+)$/gm)]
const steps = headers.map((match) => match[1].trim())
const bodyOf = (index: number): string =>
  index < 0 ? '' : text.slice(headers[index].index ?? 0, headers[index + 1]?.index ?? text.length)
const indexOf = (pattern: RegExp): number => steps.findIndex((name) => pattern.test(name))

describe('gitee-sync:Release 的 tag 必须指向 GitHub 上同一个提交', () => {
  it('把 tag 原样推到 Gitee 这一步排在「建 Gitee Release」之前', () => {
    const mirror = indexOf(/Mirror the tag to Gitee/)
    const create = indexOf(/Recreate Gitee release/)
    expect(mirror).toBeGreaterThanOrEqual(0)
    expect(create).toBeGreaterThan(mirror)
    // 强制更新:Gitee 上已经错标的 tag 也要被纠正到 GitHub 的提交
    expect(bodyOf(mirror)).toContain('+refs/tags/${TAG}:refs/tags/${TAG}')
  })

  it('推 tag 之前有完整历史(checkout 不限深度、带 tag)', () => {
    const checkout = indexOf(/Check out/)
    expect(checkout).toBeGreaterThanOrEqual(0)
    expect(checkout).toBeLessThan(indexOf(/Mirror the tag to Gitee/))
    const body = bodyOf(checkout)
    expect(body).toContain('fetch-depth: 0')
    expect(body).toContain('fetch-tags: true')
  })

  it('凭证走 credential.helper,不拼进 URL', () => {
    expect(text).toContain('credential.helper')
    expect(text).not.toMatch(/oauth2:\$\{GITEE_TOKEN\}@/)
    expect(text).not.toMatch(/https:\/\/[^ ]*GITEE_TOKEN/)
  })

  it('附件传完之后校验 Gitee 上的 tag 与 GitHub 指向同一个提交,不一致就失败', () => {
    const verify = indexOf(/Verify the Gitee tag/)
    const upload = indexOf(/Upload assets to Gitee/)
    expect(verify).toBeGreaterThan(upload)
    const body = bodyOf(verify)
    expect(body).toContain('ls-remote')
    expect(body).toMatch(/::error::/)
  })
})
