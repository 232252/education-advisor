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
import { MIRROR_RULE } from '../../scripts/lib/gitee-mirror-sync.mjs'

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

// =============================================================
// batch 237 — Release 工作流「空跑」(版本已发过)之后,gitee-sync 不该再把镜像删重建、重传
//
// 契约(workflow 的接线;判定本身在 scripts/lib/gitee-mirror-sync.mjs,另有用例):
//   - 检出之后、推 tag 之前,由脚本判定这一轮要不要重建;要跳过时它写 SKIP_SYNC=1;
//   - 下载 / 删重建 / 上传 / 汇总四步带「没打标记才跑」的条件;
//   - 推 tag 与校验 tag 不带条件(便宜、不破坏;校验失败必须让人看见);
//   - 下载后的清理规则与「哪些附件进镜像」是同一份规则。
// =============================================================

describe('gitee-sync:Release 工作流空跑之后不再重建镜像', () => {
  const onlyWhenNeeded = /if: \$\{\{ env\.SKIP_SYNC != '1' \}\}/
  const decide = indexOf(/Decide whether the mirror needs rebuilding/)

  it('判定那一步排在检出之后、推 tag 之前;触发方式与上游那一轮交给脚本', () => {
    expect(decide).toBeGreaterThan(indexOf(/Check out/))
    expect(decide).toBeLessThan(indexOf(/Mirror the tag to Gitee/))
    const body = bodyOf(decide)
    expect(body).toContain('run: node scripts/gitee-sync-plan.mjs')
    expect(body).toContain('TRIGGER_EVENT: ${{ github.event_name }}')
    expect(body).toContain('UPSTREAM_EVENT: ${{ github.event.workflow_run.event }}')
    expect(body).toContain('HEAD_SHA: ${{ github.event.workflow_run.head_sha }}')
  })

  it('下载、删重建、上传、汇总四步都带「没打标记才跑」的条件', () => {
    for (const pattern of [
      /Download GitHub release assets/,
      /Recreate Gitee release/,
      /Upload assets to Gitee/,
      /^Summary$/,
    ]) {
      const index = indexOf(pattern)
      expect(index, `找不到步骤 ${pattern}`).toBeGreaterThanOrEqual(0)
      expect(bodyOf(index).split('\n').slice(0, 4).join('\n'), `${pattern} 这一步没有带条件`).toMatch(onlyWhenNeeded)
    }
  })

  it('推 tag 与最后的校验不带条件', () => {
    for (const pattern of [/Mirror the tag to Gitee/, /Verify the Gitee tag/]) {
      expect(bodyOf(indexOf(pattern)).split('\n').slice(0, 4).join('\n'), String(pattern)).not.toMatch(onlyWhenNeeded)
    }
  })

  it('SKIP_SYNC 只有脚本写:工作流里别处不给它赋值', () => {
    expect(text).not.toContain('SKIP_SYNC=1')
    const lib = readFileSync(join(import.meta.dirname, '../../scripts/lib/gitee-mirror-sync.mjs'), 'utf8')
    expect(lib).toContain("'SKIP_SYNC=1\\n'")
  })

  it('下载后的清理规则与「哪些附件进镜像」是同一份规则', () => {
    const download = bodyOf(indexOf(/Download GitHub release assets/))
    const cleanLine = download.split('\n').find((line) => line.includes('rm -f assets/'))
    expect(cleanLine, '找不到下载后清理那一行').toBeDefined()
    const globs = [...cleanLine!.matchAll(/assets\/(\S+)/g)].map((match) => match[1])
    expect(globs).toEqual([...MIRROR_RULE.skipGlobs])
    expect(download).toContain(`MAX_BYTES=$((${MIRROR_RULE.maxAttachmentBytes / 1024 / 1024} * 1024 * 1024))`)
  })
})

// =============================================================
// batch 256 — 附件没传上去必须让 job 失败
//
// 缺陷形态:上传那一步 set -uo pipefail(没有 -e),curl 失败只 ::warning:: 并计数,
// 数完照常往下走 —— v3.3.7-beta.14 的同步 FAILED_COUNT=1,job 绿。大附件(Gitee 这条路
// 实测 69 MB 传 41 分钟)偶发被拒是常态,一次就被拒不该直接判死,但重试完还缺就必须红。
//
// 契约(workflow 的接线;核对本身在 scripts/lib/gitee-mirror-sync.mjs,另有用例):
//   - 上传每个附件最多试 3 次;失败要打印状态码与响应体(凭证打码),否则只知道「400」;
//   - 最后一步核对镜像里的附件齐不齐(跳过同步的那一轮不跑),缺了 job 失败;
//   - 这一步排在 tag 校验之后 —— 两个校验互不依赖,tag 的问题先拦。
// =============================================================

describe('gitee-sync:附件没传上去必须让 job 失败', () => {
  const onlyWhenNeeded = /if: \$\{\{ env\.SKIP_SYNC != '1' \}\}/

  it('上传每个附件最多试 3 次,失败时打印状态码与响应体(凭证打码)', () => {
    const body = bodyOf(indexOf(/Upload assets to Gitee/))
    expect(body).toMatch(/for attempt in 1 2 3/)
    expect(body).toContain('%{http_code}')
    expect(body).toContain('${body//"$GITEE_TOKEN"/***}')
  })

  it('最后一步核对镜像里的附件:跑核对脚本;跳过同步的那一轮不跑', () => {
    const verify = indexOf(/Verify the Gitee mirror has every attachment/)
    expect(verify).toBeGreaterThanOrEqual(0)
    expect(verify).toBeGreaterThan(indexOf(/Upload assets to Gitee/))
    // 排在 tag 校验之后:两个校验互不依赖,tag 的问题先拦
    expect(verify).toBeGreaterThan(indexOf(/Verify the Gitee tag/))
    const body = bodyOf(verify)
    expect(body).toContain('run: node scripts/gitee-sync-verify.mjs')
    expect(body.split('\n').slice(0, 4).join('\n')).toMatch(onlyWhenNeeded)
    // 核对要读两边的接口:凭证交给脚本
    expect(body).toContain('GITEE_TOKEN: ${{ secrets.GITEE_TOKEN }}')
    expect(body).toContain('GH_TOKEN: ${{ github.token }}')
  })
})
