#!/usr/bin/env node
// gitee-sync 的一步:下载完附件之后、建 Release 之前,把进不了镜像的从 assets/ 里删掉。
// 哪些进得了由 scripts/lib/gitee-mirror-sync.mjs 的 planMirrorAssets 决定(batch259):
//   - 别的 Release 上已有同名同大小的文件(office-kit 一个版本在多个版本里是同一份):不重传;
//   - 仓库附件总配额(Gitee 免费版 1 GB,2026-11-30 实测被拒)放不下的:不传。
// 名单与说明写进 GITHUB_ENV:SKIPPED_ASSETS / MIRROR_SKIPPED_DUPLICATE / MIRROR_SKIPPED_QUOTA /
// SKIPPED_NOTE(建 Release 时写进描述)。
//
//   node scripts/gitee-sync-assets.mjs
//
// 退出码:2 = 接线不全(缺环境变量);1 = 读不到 Gitee 的现状(镜像还没动,停下来是安全的);0 = 筛完。
import { MIRROR_RULE, runGiteeSyncAssets } from './lib/gitee-mirror-sync.mjs'

let result
try {
  result = await runGiteeSyncAssets({ env: process.env })
} catch (error) {
  const message = error?.message ?? String(error)
  console.error(`gitee-sync-assets: ${message}`)
  process.exit(/缺少环境变量/.test(message) ? 2 : 1)
}

const { plan, removed } = result
for (const { name, holder } of plan.skipped.duplicate) {
  console.log(`::warning::${name} 与 ${holder} 上的是同一份文件,不重复上传`)
}
if (plan.skipped.quota.length > 0) {
  console.log(
    `::warning::Gitee 仓库附件配额(${MIRROR_RULE.repoQuotaBytes / 1024 / 1024} MB)放不下,未同步: ${plan.skipped.quota.join(' ')}`,
  )
}
console.log(
  `gitee-sync-assets: 留下 ${plan.expected.length} 个${removed.length > 0 ? `,删掉 ${removed.length} 个(${removed.join(' ')})` : ''}`,
)
