#!/usr/bin/env node
// gitee-sync 的一步:判断这一轮要不要重建 Gitee 镜像;要跳过时往 GITHUB_ENV 写 SKIP_SYNC=1。
// 用在 gitee-sync.yml 里,排在「下载附件」之前 —— 后面带 if: env.SKIP_SYNC != '1' 的步骤据此不跑。
//
//   node scripts/gitee-sync-plan.mjs
//
// 退出码:2 = 接线不全(缺环境变量);0 = 判定完成,或接口取不到数(带告警,这一轮照常同步)。
// 判定与取数都在 scripts/lib/gitee-mirror-sync.mjs(有用例)。
import { runGiteeSyncPlan } from './lib/gitee-mirror-sync.mjs'

let result
try {
  result = await runGiteeSyncPlan({ env: process.env })
} catch (error) {
  console.error(`gitee-sync-plan: ${error?.message ?? error}`)
  process.exit(2)
}
if (result.warning) {
  console.log(`::warning::gitee-sync-plan: ${result.warning}`)
} else {
  console.log(`gitee-sync-plan: ${result.plan.reason}`)
}
