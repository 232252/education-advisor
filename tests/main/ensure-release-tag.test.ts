// =============================================================
// batch 238 — 发版流水线的 tag 只在构建全部通过之后才打,且必须指向这次构建的提交
//               (scripts/lib/ensure-release-tag.mjs)
//
// 缺陷形态:release.yml 的 prepare 任务解析完版本就「tag 不存在就打并推送」,构建排在后面。构建失败时
// tag 已经在远端上、指向一个发不出去的提交——3.3.7-beta.12 前两次发版各留下一个这样的 tag,重发前
// 得先手工删掉;不删的话 Release 会挂到旧提交上,而安装包是新提交打出来的。
//
// 契约:
//   - decideTag({ existing, buildSha }):没有 tag → 打;有且指向同一次构建的提交 → 不动;指向别的提交 → 停
//     (不挪、不覆盖:挪不挪是人的决定);
//   - ensureReleaseTag({ cwd, tag }):在检出目录里用 git 做,浅克隆(CI 的 publish 任务就是)也行;
//     tag 名只认版本号的形状(不许拿去当 git 的选项);
//   - 工作流的接线(推 tag 的步骤只在 publish 任务里、排在建 Release 之前)在
//     tests/main/release-assets.test.ts 里钉着。
//
// 真 git 的用例每条要起七八个 git 进程,Windows 上一条 2–3 秒(init / clone / push 都这个量级,
// 不是仓库的问题):远端模板只建一次、每个用例拷一份;只有「打 tag」那条用浅克隆(CI 的条件),
// 其余用普通克隆。护栏时限放到 120 秒——机器被压满时这些都是护栏,不是被测行为。
// =============================================================

import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { decideTag, ensureReleaseTag, parseLsRemote } from '../../scripts/lib/ensure-release-tag.mjs'
import { tempDir } from './helpers/temp-dir'

const TAG = 'v9.9.9'
const BUILD_SHA = 'b'.repeat(40)
const OTHER_SHA = 'o'.repeat(40)
/** 起 git 进程的护栏时限 */
const GIT_TEST_TIMEOUT = 120_000

describe('decideTag — 纯判定', () => {
  it('远端上没有这个 tag:打', () => {
    expect(decideTag({ existing: null, buildSha: BUILD_SHA, tag: TAG })).toBe('create')
  })

  it('已有、且指向这次构建的提交:不动它', () => {
    expect(decideTag({ existing: { objectSha: 'a'.repeat(40), commitSha: BUILD_SHA }, buildSha: BUILD_SHA, tag: TAG })).toBe(
      'exists',
    )
  })

  it('已有、但指向别的提交:停 —— 报错点名两个提交与处理办法', () => {
    const attempt = () => decideTag({ existing: { objectSha: 'a'.repeat(40), commitSha: OTHER_SHA }, buildSha: BUILD_SHA, tag: TAG })
    expect(attempt).toThrow(/指向 o{12}/)
    expect(attempt).toThrow(/从 b{12} 打出来/)
    expect(attempt).toThrow(/先删掉远端的 tag/)
  })
})

describe('parseLsRemote — git ls-remote 的输出', () => {
  it('带注释的 tag:ref 指向 tag 对象,^{} 那一行才是提交', () => {
    const parsed = parseLsRemote(`a${'a'.repeat(39)}\trefs/tags/${TAG}\n${BUILD_SHA}\trefs/tags/${TAG}^{}\n`)
    expect(parsed).toEqual({ objectSha: 'a'.repeat(40), commitSha: BUILD_SHA })
  })

  it('轻量 tag:ref 就是提交,没有 ^{} 那一行', () => {
    expect(parseLsRemote(`${BUILD_SHA}\trefs/tags/${TAG}\n`)).toEqual({ objectSha: BUILD_SHA, commitSha: BUILD_SHA })
  })

  it('没有这个 tag:空输出 → null', () => {
    expect(parseLsRemote('')).toBeNull()
  })
})

// ---- 真实 git:临时裸仓库当远端。提交身份与不签名都按命令给,不吃全局配置。
const LOCAL = ['-c', 'user.name=ea-test', '-c', 'user.email=ea-test@example.invalid', '-c', 'commit.gpgsign=false']
const git = (args: string[], cwd: string): string =>
  execFileSync('git', [...LOCAL, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** 远端模板:main 上两个提交,还没有任何 tag;连同有完整历史的种子仓库一起留着(往远端补 tag 时从它推) */
let template: { bare: string; seed: string; first: string; second: string } | undefined
beforeAll(() => {
  const bare = tempDir('ea-release-tag-template-', { scope: 'file' })
  const seed = tempDir('ea-release-tag-seed-', { scope: 'file' })
  git(['init', '--bare', '--initial-branch=main', bare], seed)
  git(['init', '--initial-branch=main', seed], seed)
  const commit = (text: string) => {
    writeFileSync(join(seed, 'file.txt'), text)
    git(['add', '.'], seed)
    git(['commit', '-m', text], seed)
    return git(['rev-parse', 'HEAD'], seed)
  }
  const first = commit('one')
  const second = commit('two')
  git(['push', '--quiet', bare, 'HEAD:refs/heads/main'], seed)
  template = { bare, seed, first, second }
}, GIT_TEST_TIMEOUT)

/** 给本用例拷一份远端;`tagAt` 给出时上面已经有一个指向该提交的 tag(上一轮构建失败留下的那种) */
function freshRemote(tagAt?: { commit: string; annotated?: boolean }): {
  bare: string
  seed: string
  first: string
  second: string
} {
  const { bare: from, seed, first, second } = template!
  const bare = tempDir('ea-release-tag-remote-')
  cpSync(from, bare, { recursive: true })
  if (tagAt) {
    // 种子仓库是共用的:推完就把 tag 从它身上摘掉,下一个用例还能再打
    git(tagAt.annotated === false ? ['tag', TAG, tagAt.commit] : ['tag', '-a', TAG, '-m', TAG, tagAt.commit], seed)
    git(['push', '--quiet', bare, `refs/tags/${TAG}`], seed)
    git(['tag', '-d', TAG], seed)
  }
  return { bare, seed, first, second }
}

/** 克隆出工作目录;`depth1` 时走 file:// 的智能协议,才是真的浅克隆(CI 的 publish 任务就是) */
function clone(bare: string, { depth1 = false } = {}): string {
  const work = tempDir('ea-release-tag-work-')
  const url = depth1 ? pathToFileURL(bare).href : bare
  git(['clone', '--quiet', ...(depth1 ? ['--depth', '1'] : []), '--branch', 'main', url, work], work)
  return work
}

/** 远端上这个 tag 指向的提交(剥掉 tag 对象);没有就返回空串 */
const remoteTagCommit = (bare: string): string =>
  git(['ls-remote', bare, `refs/tags/${TAG}^{}`], import.meta.dirname).split('\t')[0] ?? ''

describe('ensureReleaseTag — 真实 git', () => {
  it(
    '远端上没有 tag:在这次构建的提交上打带注释的 tag 并推上去(浅克隆,CI 的条件)',
    async () => {
      const { bare, second } = freshRemote()
      const work = clone(bare, { depth1: true })
      const result = await ensureReleaseTag({ cwd: work, tag: TAG })
      expect(result).toEqual({ action: 'create', commitSha: second })
      expect(remoteTagCommit(bare)).toBe(second)
      expect(git(['cat-file', '-t', `refs/tags/${TAG}`], work)).toBe('tag')
    },
    GIT_TEST_TIMEOUT,
  )

  it(
    '已有、指向同一次构建的提交(重跑同一个提交的那一轮):不动它',
    async () => {
      const { bare, second } = freshRemote()
      const work = clone(bare)
      await ensureReleaseTag({ cwd: work, tag: TAG })
      const tagObject = git(['rev-parse', `refs/tags/${TAG}`], work)
      expect(await ensureReleaseTag({ cwd: work, tag: TAG })).toEqual({ action: 'exists', commitSha: second })
      expect(git(['rev-parse', `refs/tags/${TAG}`], work)).toBe(tagObject)
    },
    GIT_TEST_TIMEOUT,
  )

  it(
    '已有、指向别的提交(上一轮构建失败留下的):停,远端上的 tag 不挪',
    async () => {
      const { bare, first } = freshRemote({ commit: template!.first })
      const work = clone(bare)
      const attempt = ensureReleaseTag({ cwd: work, tag: TAG })
      await expect(attempt).rejects.toThrow(/先删掉远端的 tag/)
      expect(remoteTagCommit(bare)).toBe(first)
    },
    GIT_TEST_TIMEOUT,
  )

  it(
    '已有的是轻量 tag、指向同一次构建的提交:也算对',
    async () => {
      const { bare, second } = freshRemote({ commit: template!.second, annotated: false })
      expect(await ensureReleaseTag({ cwd: clone(bare), tag: TAG })).toEqual({ action: 'exists', commitSha: second })
    },
    GIT_TEST_TIMEOUT,
  )

  it('tag 名不是版本号的形状:碰 git 之前就拒掉(不许拿去当选项)', async () => {
    const calls: string[][] = []
    const spy = async (args: string[]) => {
      calls.push(args)
      return ''
    }
    for (const bad of ['', '--exec=calc', 'v1 2', 'refs/tags/v1.0.0']) {
      await expect(ensureReleaseTag({ cwd: '.', tag: bad, git: spy })).rejects.toThrow(/tag 名/)
    }
    expect(calls).toEqual([])
  })
})

describe('入口脚本 scripts/ensure-release-tag.mjs', () => {
  const run = (cwd: string, tag: string) =>
    spawnSync(process.execPath, [join(import.meta.dirname, '..', '..', 'scripts', 'ensure-release-tag.mjs')], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, TAG: tag },
    })

  it(
    '打好并推上去:退出码 0,日志里说明是在构建通过之后',
    () => {
      const { bare } = freshRemote()
      const result = run(clone(bare), TAG)
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      expect(result.stdout).toContain(`Created and pushed ${TAG}`)
      expect(result.stdout).toContain('after all builds passed')
    },
    GIT_TEST_TIMEOUT,
  )

  it(
    'tag 指向别的提交:退出码 1,带着 workflow 能标红的 ::error::',
    () => {
      const { bare } = freshRemote({ commit: template!.first })
      const result = run(clone(bare), TAG)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('::error::')
      expect(result.stdout).not.toContain('Created')
    },
    GIT_TEST_TIMEOUT,
  )
})
