#!/usr/bin/env node
// =============================================================
// scripts/verify-vendor.mjs
//
// 校验 vendor（pi-ai）当前状态，升级前后均可跑。
// Agent 循环已改走 DeepSeek Harness，不再校验已删除的 pi-agent-core。
// 检查项：版本号、dist/index.js 存在性、关键 API 可 import、Node 版本兼容警告、
// pi-ai 与应用共用同一份依赖（四个 SDK 两边字面一致、锁文件里 pi-ai 没有自己再装一份，batch209）、
// 本地补丁完整性。
//
// 用法: npm run verify:vendor
// 退出码: 0 全部通过 / 1 有失败项
// =============================================================

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nestedRuntimeDeps, sdkPinMismatches } from './lib/vendor-pins.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

// 期望的关键导出以 1.3.0 为准：模型工厂/计费在根导出，
// getProviders/getModels/getModel 已变为 createModels() 实例方法（旧版遗留检查在 0.80.x 升级后失效）
const VENDORS = [
  { dir: 'vendor/pi-ai', module: '@earendil-works/pi-ai', apis: ['createModels', 'calculateCost'] },
]

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  const mark = ok ? '✓' : '✗'
  console.log(`  ${mark} ${name}${detail ? '  — ' + detail : ''}`)
  if (ok) pass++
  else fail++
}

/** 从 engines.node 字段提取主版本号，如 ">=22.19.0" → 22 */
function requiredNodeMajor(engines) {
  if (!engines || !engines.node) return null
  const m = String(engines.node).match(/\d+/)
  return m ? Number(m[0]) : null
}

console.log('\n================ vendor 校验 ================\n')

// 1. Node 版本兼容性（Electron 内置 Node 与 vendor engines 要求对比）
const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10)
for (const v of VENDORS) {
  let engines = null
  try {
    engines = JSON.parse(readFileSync(join(ROOT, v.dir, 'package.json'), 'utf-8')).engines
  } catch {
    /* ignore */
  }
  const reqMajor = requiredNodeMajor(engines)
  const detail = reqMajor
    ? `要求 Node >=${reqMajor}，当前 ${process.versions.node}（Electron 45 内置 Node 24）`
    : '无 engines 声明'
  // 这只是警告：engines 多半未严格校验，历史版本在 Node 20 下可跑
  check(`${v.module} Node 兼容`, true, `${detail} [仅参考]`)
}

console.log('\n--- 文件与版本 ---')
// 2. 每个 vendor：package.json 版本 + dist/index.js 存在性
for (const v of VENDORS) {
  let version = '(未知)'
  let hasPkg = false
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, v.dir, 'package.json'), 'utf-8'))
    version = `${pkg.name}@${pkg.version}`
    hasPkg = true
  } catch {
    /* ignore */
  }
  check(`${v.dir} package.json`, hasPkg, version)

  const distEntry = join(ROOT, v.dir, 'dist', 'index.js')
  check(`${v.dir}/dist/index.js 存在`, existsSync(distEntry))
}

console.log('\n--- pi-ai 与应用共用同一份依赖 (batch209) ---')
// 2b. vendor/pi-ai 是 file: 链接进来的本地包,依赖由 npm 单独解析。根里同一个包升到它的声明
//     之外,npm 就在 vendor/pi-ai/node_modules 下再装一份:应用与 pi-ai 各用一份,打包后两份都
//     进 app.asar(typebox 就这么漂过:根 1.4.7、pi-ai 一份 1.4.3)。文档写了「字面一致」,
//     这里才是查它的地方。
{
  const readJsonOr = (file) => {
    try {
      return JSON.parse(readFileSync(join(ROOT, file), 'utf-8'))
    } catch {
      return null
    }
  }
  const rootPkg = readJsonOr('package.json')
  const vendorPkg = readJsonOr('vendor/pi-ai/package.json')
  const mismatches = sdkPinMismatches(rootPkg, vendorPkg)
  check(
    'pi-ai 的四个 SDK 与根 package.json 字面一致',
    mismatches.length === 0,
    mismatches.map((m) => `${m.name}（根 ${m.root ?? '未声明'} / pi-ai ${m.vendor ?? '未声明'}）`).join('; '),
  )
  const nested = nestedRuntimeDeps(readJsonOr('package-lock.json'))
  check(
    'pi-ai 没有自己再装一份运行时依赖（与应用共用 node_modules）',
    nested.length === 0,
    nested.length
      ? `${nested.map((n) => `${n.name}@${n.version}`).join(', ')} —— 把 vendor/pi-ai/package.json 的钉点与根对齐后重新 npm install`
      : '',
  )
}

console.log('\n--- API 可 import 性（dynamic import）---')
// 3. 动态导入并验证关键导出存在（这是运行时真实加载路径）
for (const v of VENDORS) {
  try {
    const mod = await import(v.module)
    for (const api of v.apis) {
      check(`${v.module} 导出 ${api}`, typeof mod[api] !== 'undefined' && mod[api] !== null)
    }
  } catch (e) {
    check(`${v.module} 可 import`, false, e instanceof Error ? e.message : String(e))
  }
}

console.log('\n--- Submitty schema 参照 (vendor/submitty) ---')
// 4. 批改子系统的上游参照面：UPSTREAM.json pin + 文件哈希
{
  const submittyDir = join(ROOT, 'vendor', 'submitty')
  try {
    const upstream = JSON.parse(readFileSync(join(submittyDir, 'UPSTREAM.json'), 'utf-8'))
    check('submitty UPSTREAM.json tag', /^v\d+\.\d+\.\d+$/.test(upstream.tag ?? ''), upstream.tag ?? '')
    check(
      'submitty UPSTREAM.json commit',
      /^[0-9a-f]{40}$/.test(upstream.commit ?? ''),
      (upstream.commit ?? '').slice(0, 8),
    )
    for (const f of upstream.files ?? []) {
      const file = join(submittyDir, f.path)
      const exists = existsSync(file)
      check(`submitty ${f.path} 存在`, exists)
      if (exists) {
        const actual = createHash('sha256').update(readFileSync(file)).digest('hex')
        check(`submitty ${f.path} sha256 一致`, actual === f.sha256)
      }
    }
  } catch (e) {
    check('submitty UPSTREAM.json 可读', false, e instanceof Error ? e.message : String(e))
  }
}

console.log('\n--- pi-ai 本地补丁完整性 (batch162) ---')
// 5. vendor/pi-ai 不是纯上游快照:在 npm 1.4.0 的基础上有**两处本地补丁**,
//    共触及 6 个 dist 文件。升级 vendor(或 rollback/vendor 还原)时必须重新
//    打补丁,否则打包后会出现:
//      a) Bedrock 流式 chunk 未产出 → 运行时报"模块不存在"(静态 import 补丁丢失);
//      b) 流式 tool call 每个 delta 都重解析整段 partial JSON(O(n²))→ 长工具调用卡顿。
//    这两条都难以被单测发现(上游类型未变、逻辑仍在跑只是慢/在打包后才炸),
//    所以在此门禁里逐字校验。
{
  const piDist = join(ROOT, 'vendor', 'pi-ai', 'dist', 'api')
  const readOr = (name) => {
    try {
      return readFileSync(join(piDist, name), 'utf-8')
    } catch {
      return null
    }
  }

  // a) 静态 import 补丁:上游用变量说明符隐藏模块,bundler 无法 emit 该 chunk
  const lazySrc = readOr('bedrock-converse-stream.lazy.js')
  check('pi-ai 补丁: bedrock lazy 脚本存在', lazySrc !== null)
  if (lazySrc !== null) {
    check(
      'pi-ai 补丁: bedrock 静态 import(打包后可 emit chunk)',
      lazySrc.includes('await import("./bedrock-converse-stream.js")'),
      '上游变量说明符会让 Electron 打包后 import 不存在的文件',
    )
    check(
      'pi-ai 补丁: 未退回 importNodeOnlyApi 变量说明符',
      !lazySrc.includes('importNodeOnlyApi("./bedrock-converse-stream.ts")'),
    )
  }

  // b) 流式 tool call arguments 补丁:5 个 provider 的 **delta 帧**里不再逐帧
  //    重解析整段 partial JSON(上游形态 O(n²))。注意:完成帧(done/最终事件)
  //    里的解析是必要的,必须保留 —— 所以判定用"累积行(含 +)紧跟 parse"的
  //    相邻形态,而不是简单的"出现 parseStreamingJson"。
  const streamingFiles = [
    'anthropic-messages.js',
    'bedrock-converse-stream.js',
    'mistral-conversations.js',
    'openai-completions.js',
    'openai-responses-shared.js',
  ]
  const eagerParseRe =
    /(?:partialJson|partialArgs)[^\n]*\+[^\n]*\n\s*[^\n]*\.arguments\s*=\s*parseStreamingJson\(/
  for (const file of streamingFiles) {
    const src = readOr(file)
    check(`pi-ai 补丁: ${file} 存在`, src !== null)
    if (src === null) continue
    const eager = eagerParseRe.test(src)
    check(
      `pi-ai 补丁: ${file} 不在 delta 帧内重解析 partial JSON`,
      !eager,
      eager ? '发现"累积后立刻 parseStreamingJson"—— 本地补丁丢失,长工具调用会 O(n²)' : '',
    )
  }
}

console.log('\n==============================================')
console.log(`  结果: ${pass} 通过, ${fail} 失败`)
if (fail > 0) {
  console.log('  ❌ vendor 校验未通过，建议运行 npm run rollback:vendor 还原。')
  process.exit(1)
}
console.log('  ✅ vendor 校验通过。')
