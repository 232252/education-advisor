// =============================================================
// 发版流水线的 tag:构建全部通过之后才打,且必须指向这次构建的提交(batch238)
//
// 缺陷形态:release.yml 的 prepare 任务解析完版本就「tag 不存在就打并推送」,构建排在后面。
// 构建失败时 tag 已经在远端上、指向一个发不出去的提交——3.3.7-beta.12 前两次发版各留下一个
// 这样的 tag,重发前得先手工删掉;不删的话 Release 会挂到旧提交上,而安装包是新提交打出来的。
//
// 做法:「推 tag」挪进 publish 任务、排在建 Release 之前(四个平台都过了才打)。
//   - decideTag({ existing, buildSha }):纯函数——没有 tag 就打;有且指向同一次构建的提交就不动;
//     指向别的提交就停(不挪、不覆盖:挪不挪是人的决定);
//   - ensureReleaseTag({ cwd, tag }):在检出目录里用 git 做,浅克隆(CI 的 publish 任务就是)也行。
// 推 tag 用 GITHUB_TOKEN,不会再触发发版 workflow。
// =============================================================

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 版本 tag 的形状:只认它,免得 tag 名被当成 git 的选项 */
const TAG_SHAPE = /^v\d+\.\d+\.\d+[0-9A-Za-z.-]*$/
/** 打 tag 的身份:与此前 prepare 任务里用的一致 */
export const BOT_IDENTITY = Object.freeze({ name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' })

const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 12) : String(sha))

/**
 * `git ls-remote` 的输出(每行「对象<TAB>引用名」,只查了这一个 tag 的两种写法)里,
 * 这个 tag 有没有、指向哪个提交。没有就返回 null。
 * 带注释的 tag:ref 指向 tag 对象,`^{}` 那一行才是它指向的提交;轻量 tag 的 ref 就是提交。
 */
export function parseLsRemote(output) {
  const lines = output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, ref] = line.split('\t')
      return { sha, ref }
    })
  const refLine = lines.find((line) => !line.ref?.endsWith('^{}'))
  if (!refLine?.sha) return null
  const peeled = lines.find((line) => line.ref === `${refLine.ref}^{}`)?.sha
  return { objectSha: refLine.sha, commitSha: peeled ?? refLine.sha }
}

/** 没有 tag → 'create';有且指向这次构建的提交 → 'exists';指向别的提交 → 抛错。 */
export function decideTag({ existing, buildSha, tag }) {
  if (!existing) return 'create'
  if (existing.commitSha === buildSha) return 'exists'
  throw new Error(
    `tag ${tag} 已存在且指向 ${short(existing.commitSha)},而这次的安装包是从 ${short(buildSha)} 打出来的 —— ` +
      '不把安装包挂到指向别处的 tag 上。要在这次的提交上重发:先删掉远端的 tag 再触发。',
  )
}

async function runGit(args, cwd) {
  return (await execFileAsync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })).stdout
}

/**
 * 远端上没有这个 tag 就在 HEAD(这次构建的提交)上打带注释的 tag 并推送;已有则必须指向同一个提交。
 * 在 publish 任务的检出目录里跑:深度 1 的浅克隆也行(打 tag 只要 HEAD 那个提交在)。
 */
export async function ensureReleaseTag({ cwd, tag, git = runGit, identity = BOT_IDENTITY }) {
  if (typeof tag !== 'string' || !TAG_SHAPE.test(tag)) {
    throw new Error(`tag 名不是版本号的形状(形如 v3.3.7-beta.12):${JSON.stringify(tag)}`)
  }
  const buildSha = (await git(['rev-parse', 'HEAD'], cwd)).trim()
  const remote = await git(['ls-remote', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`], cwd)
  const action = decideTag({ existing: parseLsRemote(remote), buildSha, tag })
  if (action === 'create') {
    await git(
      [
        '-c',
        `user.name=${identity.name}`,
        '-c',
        `user.email=${identity.email}`,
        '-c',
        'tag.gpgSign=false',
        'tag',
        '-a',
        tag,
        '-m',
        tag,
        buildSha,
      ],
      cwd,
    )
    await git(['push', 'origin', `refs/tags/${tag}`], cwd)
  }
  return { action, commitSha: buildSha }
}
