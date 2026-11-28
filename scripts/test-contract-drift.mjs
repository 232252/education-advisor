#!/usr/bin/env node
// =============================================================
// scripts/test-contract-drift.mjs
//
// 「测试契约漂移」巡检:找出**测试文件停更之后、被测源码又被改过多次**的测试,
// 按"被测源码在测试停更后的提交次数"排序。
//
// 为什么需要它:本仓库多次出现「源码契约已演进、测试断言仍停在旧行为」,
// 直到全量跑测才暴露(batch143 一次性收回三处,长期红灯)。全量跑测能发现
// 红灯,但发现不了"测试仍然绿、却已不再覆盖新契约"的隐性漂移。
//
// 为什么不用单纯的"文件年龄差":源码常因无关小改动而变新,单看日期会 100+
// 条误报。这里改成看**提交次数**:测试停更后,它 import 的源码被提交了多少次,
// 次数越多说明契约演进越多,越值得人工复核。
//
// 口径:
//   - 取每个测试文件里 import 到的仓库内源码(相对路径 + @main/@renderer/@shared 别名),
//     不看第三方包;
//   - 一次 `git log --name-only` 扫描建立「提交 → 触碰文件集合」列表;
//   - 对每个测试:统计「时间晚于该测试最近一次提交」且触碰过其被测源码的提交数
//     (touchCount),以及被测源码最近改动距今的天数(sourceAgeDays);
//   - 只报告 touchCount ≥ --min-commits(默认 3)的条目,按 touchCount 降序取前 --top。
//
// 退出码:默认 0(纯巡检,不阻塞 CI);加 --check 时发现任何超阈条目即 1
// (适合发布前人工巡检,不适合当硬门禁 —— 漂移只是"该复核"的信号)。
//
// 用法:
//   node scripts/test-contract-drift.mjs
//   node scripts/test-contract-drift.mjs --min-commits 5 --top 40
//   node scripts/test-contract-drift.mjs --check --min-commits 8
// =============================================================

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

// ---------- 参数 ----------
function argValue(name, fallback) {
  const i = process.argv.indexOf(name)
  if (i < 0 || i + 1 >= process.argv.length) return fallback
  const raw = Number(process.argv[i + 1])
  return Number.isFinite(raw) ? raw : fallback
}
const MIN_COMMITS = argValue('--min-commits', 5)
const TOP = argValue('--top', 30)
const SCAN_COMMITS = argValue('--commits', 2000)
/**
 * 被测源码在扫描窗口内的总提交数超过此值 → 视为"热点文件"
 * (en.json / ipc-channels.ts 这类中枢文件被无数无关批次改到,单看 touchCount
 *  全是噪音),不参与漂移统计;只剩热点依赖的测试直接跳过。
 */
const HUB_COMMITS = argValue('--hub-threshold', 25)
const CHECK = process.argv.includes('--check')

const ALIASES = {
  '@main/': 'src/main/',
  '@renderer/': 'src/renderer/',
  '@shared/': 'src/shared/',
}

// ---------- 文件枚举 ----------
function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'release') continue
    const full = path.join(dir, name)
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const isTestFile = (f) => /\.(test|spec)\.(ts|tsx)$/.test(f)
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/')

const testFiles = [
  ...walk(path.join(ROOT, 'tests')).filter(isTestFile),
  ...walk(path.join(ROOT, 'src')).filter(isTestFile),
]

// ---------- git: 提交列表(倒序) ----------
/** @returns {Array<{ts:number, files:string[]}>} 由新到旧 */
function readCommits() {
  let output = ''
  try {
    output = execFileSync(
      'git',
      ['log', '--name-only', '--format=@@%ct', '--no-renames', '-n', String(SCAN_COMMITS)],
      { cwd: ROOT, maxBuffer: 512 * 1024 * 1024, encoding: 'utf8' },
    )
  } catch {
    return []
  }
  const commits = []
  let current = null
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('@@')) {
      current = { ts: Number(line.slice(2)) || 0, files: [] }
      commits.push(current)
      continue
    }
    const file = line.trim()
    if (!file || !current) continue
    current.files.push(file)
  }
  return commits
}

/** 文件 → 最近一次提交时间 */
function lastCommitMap(commits) {
  const map = new Map()
  for (const c of commits) {
    for (const f of c.files) if (!map.has(f)) map.set(f, c.ts)
  }
  return map
}

// ---------- import 解析 ----------
const IMPORT_RE = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g

function importedSources(testFile) {
  let src = ''
  try {
    src = readFileSync(testFile, 'utf8')
  } catch {
    return []
  }
  const dir = path.dirname(testFile)
  const out = new Set()
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1]
    let resolved = null
    if (spec.startsWith('.')) {
      resolved = path.resolve(dir, spec)
    } else {
      for (const [alias, target] of Object.entries(ALIASES)) {
        if (spec.startsWith(alias)) {
          resolved = path.join(ROOT, target, spec.slice(alias.length))
          break
        }
      }
    }
    if (!resolved) continue
    for (const candidate of [
      resolved,
      `${resolved}.ts`,
      `${resolved}.tsx`,
      path.join(resolved, 'index.ts'),
      path.join(resolved, 'index.tsx'),
    ]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        const r = rel(candidate)
        if (!isTestFile(r) && !r.startsWith('node_modules')) out.add(r)
        break
      }
    }
  }
  return [...out]
}

// ---------- 主流程 ----------
const commits = readCommits()
if (commits.length === 0) {
  console.error('[test-contract-drift] 无法读取 git 历史(浅克隆?)。跳过。')
  process.exit(0)
}
const lastCommit = lastCommitMap(commits)
// 每个文件在扫描窗口内的总提交数(用于识别中枢/热点文件)
const totalTouches = new Map()
for (const c of commits) {
  for (const f of c.files) totalTouches.set(f, (totalTouches.get(f) ?? 0) + 1)
}
const isHub = (f) => (totalTouches.get(f) ?? 0) > HUB_COMMITS
const nowTs = Math.floor(Date.now() / 1000)
const daysAgo = (ts) => (ts ? Math.round((nowTs - ts) / 86400) : null)

const findings = []
let scanned = 0
let skippedNoHistory = 0

for (const abs of testFiles) {
  const testRel = rel(abs)
  const sources = importedSources(abs)
  if (sources.length === 0) continue
  scanned++
  const testTs = lastCommit.get(testRel)
  if (!testTs) {
    skippedNoHistory++
    continue
  }
  const sourceSet = new Set(sources)
  // 热点中枢文件不参与漂移统计(改了它不等于契约变了)
  const meaningful = sources.filter((s) => !isHub(s))
  if (meaningful.length === 0) continue
  const meaningfulSet = new Set(meaningful)
  let touchCount = 0
  let newestSourceTs = 0
  let newestSource = ''
  for (const c of commits) {
    if (c.ts <= testTs) continue // 只看测试停更之后的提交
    let touched = false
    for (const f of c.files) {
      if (!meaningfulSet.has(f)) continue
      touched = true
      if (c.ts > newestSourceTs) {
        newestSourceTs = c.ts
        newestSource = f
      }
    }
    if (touched) touchCount++
  }
  if (touchCount < MIN_COMMITS) continue
  findings.push({
    touchCount,
    testRel,
    testAgeDays: daysAgo(testTs),
    newestSource,
    sourceAgeDays: daysAgo(newestSourceTs),
  })
}

findings.sort((a, b) => b.touchCount - a.touchCount || (b.sourceAgeDays ?? 0) - (a.sourceAgeDays ?? 0))

console.log(
  `[test-contract-drift] 扫描 ${scanned} 个含源码 import 的测试文件;` +
    `「测试停更后被测源码被改过 ≥ ${MIN_COMMITS} 次」的 ${findings.length} 个` +
    (skippedNoHistory ? `(跳过 ${skippedNoHistory} 个无历史的新测试)` : ''),
)
if (findings.length > 0) {
  console.log('')
  console.log('  改动次数  测试最近更新   被测源码  测试文件')
  for (const f of findings.slice(0, TOP)) {
    console.log(
      `  ${String(f.touchCount).padStart(6)}  ${String(f.testAgeDays).padStart(6)} 天前  ` +
        `${String(f.sourceAgeDays ?? '?').padStart(4)} 天前  ${f.testRel}`,
    )
    console.log(`             └ 最近改动: ${f.newestSource}`)
  }
  if (findings.length > TOP) {
    console.log(`  … 其余 ${findings.length - TOP} 条略(--top 调整)`)
  }
  console.log('')
  console.log(
    '  说明:touchCount 高 = 契约可能已演进多次而测试未跟随;不等于测试已失效。' +
      '逐条确认后,确属陈旧断言的按 batch143 方式先写红再改绿。',
  )
}

if (CHECK && findings.length > 0) {
  console.error(`\n[test-contract-drift] --check 失败:${findings.length} 个测试漂移超阈`)
  process.exit(1)
}
process.exit(0)
