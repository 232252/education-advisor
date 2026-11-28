#!/usr/bin/env node
// =============================================================
// scripts/privacy-stale-refs.mjs
// 远端上还指向「主线历史之外」提交的 tag。
//
// 主线历史在 2026-09 改写过。改写只动了主线:远端上在此之前打的 tag 仍钉在旧提交上,
// clone 带 tag 的仓库就拿得到它们。收口之前要能随时盘清楚「还剩哪些」,这就是本脚本。
//
// 用法:
//   node scripts/privacy-stale-refs.mjs            # 盘点 origin(配置了 gitee 就一并)
//   node scripts/privacy-stale-refs.mjs --check    # 有非留档的 tag 指向主线之外 → 退出码 1
//   node scripts/privacy-stale-refs.mjs --scan     # 再用现行隐私门禁扫这些 tag 的顶层树
//                                                  # (逐个检出到仓库外的临时 worktree;只输出计数与路径)
//
// 分支不参与判定:开发分支、dependabot 分支本来就还没并进主线,只列出来供参考。
// 留档 tag(archive/*)放过:它们是改写之后才建的。
// =============================================================

import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseLsRemote, staleRefs } from './lib/privacy-stale-refs.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')
const SCAN = process.argv.includes('--scan')
const GATE_FILES = ['privacy-gate.mjs', 'privacy-denylist.txt', 'privacy-allowlist.txt']

const git = (args, cwd = ROOT) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const tryGit = (args, cwd = ROOT) => {
  try {
    return git(args, cwd)
  } catch {
    return null
  }
}

const remotes = (tryGit(['remote']) ?? '').split(/\r?\n/).filter((name) => name === 'origin' || name === 'gitee')
let staleTags = 0
for (const remote of remotes) {
  // 对象要落到本地才判得了祖先关系;tag 取到独立命名空间,不动本地 tag
  tryGit(['fetch', '--quiet', '--no-tags', remote, 'main'])
  tryGit(['fetch', '--quiet', '--no-tags', remote, `+refs/tags/*:refs/remotes/${remote}-tags/*`])
  const mainSha = tryGit(['rev-parse', `${remote}/main`])
  if (!mainSha) {
    console.log(`\n== ${remote}:取不到 ${remote}/main,跳过`)
    continue
  }
  const isContained = (sha) => {
    if (tryGit(['cat-file', '-t', `${sha}^{commit}`]) !== 'commit') return false
    return tryGit(['merge-base', '--is-ancestor', `${sha}^{commit}`, mainSha]) !== null
  }
  const { tags, branches } = staleRefs(parseLsRemote(git(['ls-remote', remote])), isContained)
  staleTags += tags.length
  console.log(`\n== ${remote}:主线之外的 tag ${tags.length} 个,分支 ${branches.length} 个`)
  for (const tag of tags) {
    const date = tryGit(['log', '-1', '--format=%cs', `${tag.sha}^{commit}`]) ?? '????-??-??'
    console.log(`   ${date}  ${tag.sha.slice(0, 8)}  ${tag.name}`)
  }
  if (branches.length) console.log(`   分支(仅供参考): ${branches.map((b) => b.name).join(', ')}`)
  if (!SCAN) continue
  for (const tag of tags) {
    const commit = tryGit(['rev-parse', `${tag.sha}^{commit}`])
    if (!commit) continue
    const dir = join(tmpdir(), 'ea-privacy-probe', commit)
    mkdirSync(dirname(dir), { recursive: true })
    try {
      git(['worktree', 'add', '--detach', dir, commit])
      mkdirSync(join(dir, 'scripts'), { recursive: true })
      for (const file of GATE_FILES) copyFileSync(join(ROOT, 'scripts', file), join(dir, 'scripts', file))
      const out = spawnSync(process.execPath, ['scripts/privacy-gate.mjs', '--all'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      const text = `${out.stdout}\n${out.stderr}`
      const hitLines = text.split(/\r?\n/).filter((line) => /^\s+\[/.test(line))
      const files = [...new Set(hitLines.map((line) => (line.match(/\]\s+(\S+?):\d+/) ?? [])[1]).filter(Boolean))]
      const count = Number((text.match(/发现 (\d+) 处/) ?? [])[1] ?? 0)
      console.log(
        `   扫描 ${tag.name}: ${count > 0 ? `命中 ${count} 处 / ${files.length} 个文件(${files.slice(0, 4).join(', ')}${files.length > 4 ? ' …' : ''})` : out.status === 0 ? '顶层树通过' : `exit ${out.status}`}`,
      )
    } catch (error) {
      console.log(`   扫描 ${tag.name} 失败: ${error.message.split('\n')[0]}`)
    } finally {
      tryGit(['worktree', 'remove', '--force', dir])
    }
  }
}
tryGit(['worktree', 'prune'])
console.log(`\n合计:主线之外的 tag ${staleTags} 个`)
if (CHECK && staleTags > 0) {
  console.error('历史改写尚未收口:仍有 tag 指向主线历史之外的提交(见 docs/QUALITY_LOOP.md 候选 13)')
  process.exit(1)
}
