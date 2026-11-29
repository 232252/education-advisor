#!/usr/bin/env node
// 发版流水线 publish 任务的一步:tag 不存在就在这次构建的提交上打并推送;已存在时必须指向同一次构建的提交。
// 用在 release.yml 里,排在「Create release」之前 —— 四个平台都构建通过才走到这里。
//
//   TAG=v3.3.7-beta.12 node scripts/ensure-release-tag.mjs
//
// 退出码:0 = 打好了,或本来就对;1 = tag 指向别的提交(或 tag 名不对)——不挪、不覆盖,停下来让人决定。
// 判定与做法在 scripts/lib/ensure-release-tag.mjs(有用例)。
import { ensureReleaseTag } from './lib/ensure-release-tag.mjs'

const tag = process.env.TAG ?? ''
try {
  const result = await ensureReleaseTag({ cwd: process.cwd(), tag })
  const where = result.commitSha.slice(0, 12)
  console.log(
    result.action === 'create'
      ? `Created and pushed ${tag} at ${where} (after all builds passed)`
      : `Tag ${tag} already exists at ${where}`,
  )
} catch (error) {
  console.error(`::error::ensure-release-tag: ${error?.message ?? error}`)
  process.exit(1)
}
