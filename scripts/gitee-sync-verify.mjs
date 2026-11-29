#!/usr/bin/env node
// gitee-sync 的一步:同步做完后核对 Gitee 镜像里的附件齐不齐,缺了就让 job 失败。
// 用在 gitee-sync.yml 的最后一步(batch256)—— 上传那一步对失败的附件只告警,job 照样绿。
//
//   node scripts/gitee-sync-verify.mjs
//
// 退出码:2 = 接线不全(缺环境变量);1 = 缺附件,或核对不了;0 = 齐全。
// 核对与取数都在 scripts/lib/gitee-mirror-sync.mjs(有用例)。
import { runGiteeSyncVerify } from './lib/gitee-mirror-sync.mjs'

let result
try {
  result = await runGiteeSyncVerify({ env: process.env })
} catch (error) {
  console.error(`gitee-sync-verify: ${error?.message ?? error}`)
  process.exit(2)
}
if (result.warning) {
  console.log(`::error::gitee-sync-verify: ${result.warning}`)
  process.exit(1)
}
if (!result.ok) {
  console.log(`::error::Gitee 镜像缺附件: ${result.missing.join(' ')}(上传失败或还没传完;重新同步用 workflow_dispatch 指定 tag)`)
  process.exit(1)
}
console.log(`gitee-sync-verify: ${process.env.TAG} 的附件都在镜像里`)
