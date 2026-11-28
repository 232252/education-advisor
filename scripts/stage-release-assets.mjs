#!/usr/bin/env node
// 发布资产整理:把要发布的文件平铺到 artifacts/stage/,同名的更新描述文件合并成一份。
// 用在 release.yml 的发布任务里,上传动作只认 artifacts/stage/* —— 目标名就是资产名。
//
//   node scripts/stage-release-assets.mjs artifacts
//
// 退出码非零 = 不能发布(撞名、版本不一致、没有安装包),此时不会创建 Release。
import { resolve } from 'node:path'
import { stageReleaseAssets } from './lib/release-assets.mjs'

const artifacts = resolve(process.argv[2] ?? 'artifacts')
const result = stageReleaseAssets(artifacts)

for (const file of result.staged) console.log(`${String(file.bytes).padStart(12)}  ${file.name}  <-  ${file.source}`)
const total = result.staged.reduce((sum, file) => sum + file.bytes, 0)
console.log(`共 ${result.staged.length} 个资产,${(total / 1_000_000).toFixed(0)} MB;合并过的更新描述: ${result.merged.join(', ') || '无'}`)
