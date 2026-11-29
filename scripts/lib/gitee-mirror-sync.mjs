// =============================================================
// Gitee 镜像同步的判定(batch237)
//
// 缺陷形态:每次往 main 推提交,Release 工作流都会跑一遍;版本已发过时它只解析版本就
// 「成功结束」。gitee-sync 监听的是 workflow_run completed —— 不管那一轮有没有真的发布,
// 照旧把 Gitee 上的 Release 删掉重建、把约 70 MB 的 office-kit 重传一遍(上传这一步实测 54–103 分钟,
// 期间镜像缺附件),后面真正发布了新版本的那次同步还得排队等它。
//
// 做法:要不要重建只看两件事 —— 这一轮有没有新发布、镜像完不完好。
//   - 手动指定 tag 触发,或 Release 工作流本身是手动触发的(补发):重建;
//   - Release 工作流这一轮跑的提交就是 tag 指向的提交:重建(真发布了);
//   - 其余情况(空跑)看镜像:该在的附件都在就跳过,缺了就补 —— 上一轮同步失败留下的
//     缺口靠这个在下一次推 main 时自愈。
//
// 契约:
//   - mirroredAssetNames(assets):哪些附件进镜像。工作流里下载后的清理规则照同一份
//     (tests/main/gitee-sync-tag-mirror.test.ts 钉着两边一致);
//   - planGiteeSync(input):纯函数,返回 { skip, missing, reason };
//   - loadGiteeSyncInputs(...):取数(两边都是只读接口;404 只发生在 Gitee 没建 Release 时);
//   - runGiteeSyncPlan({ env }):工作流那一步——取数、判定、要跳过时往 GITHUB_ENV 追加 SKIP_SYNC=1;
//   - runGiteeSyncVerify({ env }):最后一步——同步做完后核对镜像里的附件齐不齐(batch256)。
// =============================================================

import { appendFileSync } from 'node:fs'
const MB = 1024 * 1024

/** 哪些附件进 Gitee 镜像。 */
export const MIRROR_RULE = Object.freeze({
  // 只给 GitHub 差量更新用、对手动下载没用的:不进(体积大,控制 Gitee 附件总量)
  skipGlobs: Object.freeze(['*.blockmap', '*-x64.zip', '*-arm64.zip', '*.AppImage']),
  // Gitee 免费版单附件 100MB 上限:超限的不传,Release 描述里追加下载指引
  maxAttachmentBytes: 100 * MB,
})

const globToRegExp = (glob) =>
  new RegExp(`^${glob.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
const SKIP_PATTERNS = MIRROR_RULE.skipGlobs.map(globToRegExp)

/** 该出现在 Gitee 镜像里的附件名(按名字排序,与 GitHub 上的排列无关)。 */
export function mirroredAssetNames(assets) {
  return assets
    .filter(({ name, size }) => size <= MIRROR_RULE.maxAttachmentBytes && !SKIP_PATTERNS.some((re) => re.test(name)))
    .map(({ name }) => name)
    .sort()
}

const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 12) : String(sha))

/** 该在镜像里、却不在的附件名(按名字排序)。判定与同步后的核对看的是同一个缺口。 */
export function missingMirroredAssets(githubAssets, giteeAttachmentNames) {
  const mirrored = new Set(giteeAttachmentNames)
  return mirroredAssetNames(githubAssets).filter((name) => !mirrored.has(name))
}

/**
 * 这一轮要不要重建镜像。
 * triggerEvent 是 gitee-sync 自己的触发方式,upstreamEvent 是 Release 工作流的触发方式。
 */
export function planGiteeSync({ triggerEvent, upstreamEvent, headSha, tag, githubAssets, giteeAttachmentNames }) {
  const missing = missingMirroredAssets(githubAssets, giteeAttachmentNames)
  const mirrorState =
    missing.length === 0 ? 'Gitee 镜像完好' : `Gitee 镜像不完整(缺 ${missing.join(' ')})`
  if (triggerEvent !== 'workflow_run') {
    return { skip: false, missing, reason: `手动指定 tag 触发(补同步):重建镜像。${mirrorState}` }
  }
  if (upstreamEvent !== 'push') {
    return {
      skip: false,
      missing,
      reason: `Release 工作流是手动触发的(${upstreamEvent},补发):安装包重传过,镜像跟着重建。${mirrorState}`,
    }
  }
  // 推 tag 触发的那一轮,head_sha 实测就是 tag 指向的提交(v3.3.7-beta.5 / beta.6 那几次的 run);
  // tag 对象也认,免得口径变了把真发布判成空跑
  if (headSha === tag.commitSha || headSha === tag.objectSha) {
    return {
      skip: false,
      missing,
      reason: `Release 工作流这一轮发布的提交 ${short(headSha)} 就是 tag 指向的提交:同步。${mirrorState}`,
    }
  }
  const idle = `Release 工作流这一轮没有新发布(跑的是 ${short(headSha)},tag 指向 ${short(tag.commitSha)})`
  if (missing.length > 0) return { skip: false, missing, reason: `${idle},但 ${mirrorState}:补同步。` }
  return {
    skip: true,
    missing,
    reason: `${idle},${mirrorState}:跳过下载、重建与上传(要补同步用 workflow_dispatch 指定 tag)`,
  }
}

const DEFAULT_API_ROOTS = Object.freeze({
  github: 'https://api.github.com',
  gitee: 'https://gitee.com/api/v5',
})
const REQUEST_TIMEOUT_MS = 30_000

/**
 * GET 一个 JSON 接口。404 返回 null(调用方决定算不算异常);其它非 2xx 抛错,报错只带路径
 * 不带查询串(Gitee 的凭证在查询串里)。
 */
export async function fetchJson(url, { token, fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const { pathname, searchParams } = new URL(url)
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'ea-gitee-sync', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${pathname} 返回 HTTP ${response.status}`)
  return response.json()
}

/**
 * 取判定要用的数:tag 指向的提交(带注释的 tag 剥一层)、GitHub 上的附件、Gitee 上已有的附件。
 * 两边都只读。GitHub 上 tag 或 Release 不存在直接抛 —— 没有它们,后面的镜像与校验也过不了。
 */
export async function loadGiteeSyncInputs({
  repo,
  tag,
  ghToken,
  giteeOwner,
  giteeRepo,
  giteeToken,
  fetchImpl = fetch,
  apiRoots = DEFAULT_API_ROOTS,
}) {
  const encodedTag = encodeURIComponent(tag)
  const github = (path) =>
    fetchJson(`${apiRoots.github}/repos/${repo}/${path}`, { token: ghToken, fetchImpl })
  const gitee = (path) => {
    const url = new URL(`${apiRoots.gitee}/repos/${giteeOwner}/${giteeRepo}/${path}`)
    // Gitee v5 的凭证走查询串,与本工作流其它步骤一致;不进日志
    if (giteeToken) url.searchParams.set('access_token', giteeToken)
    return fetchJson(url.href, { fetchImpl })
  }

  const ref = await github(`git/ref/tags/${encodedTag}`)
  if (!ref) throw new Error(`GitHub 上不存在 tag ${tag}`)
  let commitSha = ref.object.sha
  if (ref.object.type === 'tag') {
    const peeled = await github(`git/tags/${commitSha}`)
    if (!peeled) throw new Error(`GitHub 上 tag ${tag} 的对象取不到`)
    commitSha = peeled.object.sha
  }

  const release = await github(`releases/tags/${encodedTag}`)
  if (!release) throw new Error(`GitHub 上不存在 Release ${tag}`)
  const giteeRelease = await gitee(`releases/tags/${encodedTag}`)
  const attachments = giteeRelease
    ? await gitee(`releases/${giteeRelease.id}/attach_files?per_page=100`)
    : []
  return {
    tag: { objectSha: ref.object.sha, commitSha },
    githubAssets: release.assets.map(({ name, size }) => ({ name, size })),
    giteeAttachmentNames: (attachments ?? []).map(({ name }) => name),
  }
}

const REQUIRED_ENV = Object.freeze(['TAG', 'TRIGGER_EVENT', 'GITHUB_REPOSITORY', 'GITEE_OWNER', 'GITEE_REPO'])
/** 只有 Release 工作流触发的那一轮才有「上游那一轮」可比;手动指定 tag 触发时这两项为空 */
const REQUIRED_AFTER_RELEASE_RUN = Object.freeze(['UPSTREAM_EVENT', 'HEAD_SHA'])

/**
 * 工作流那一步:取数 → 判定 → 要跳过时往 GITHUB_ENV 追加 SKIP_SYNC=1。
 * 接口取不到数时不下「跳过」的结论:照常同步,带一条告警返回。接线不全(缺环境变量)直接抛错。
 */
export async function runGiteeSyncPlan({
  env,
  fetchImpl = fetch,
  apiRoots = DEFAULT_API_ROOTS,
  appendEnv = appendFileSync,
}) {
  const required =
    env.TRIGGER_EVENT === 'workflow_run' ? [...REQUIRED_ENV, ...REQUIRED_AFTER_RELEASE_RUN] : [...REQUIRED_ENV]
  const missing = required.filter((name) => !env[name])
  if (missing.length > 0) throw new Error(`缺少环境变量 ${missing.join(' ')}`)
  let inputs
  try {
    inputs = await loadGiteeSyncInputs({
      repo: env.GITHUB_REPOSITORY,
      tag: env.TAG,
      ghToken: env.GH_TOKEN,
      giteeOwner: env.GITEE_OWNER,
      giteeRepo: env.GITEE_REPO,
      giteeToken: env.GITEE_TOKEN,
      fetchImpl,
      apiRoots,
    })
  } catch (error) {
    return {
      plan: null,
      skipWritten: false,
      warning: `镜像要不要重建判断不了(${error?.message ?? error}),这一轮照常同步`,
    }
  }
  const plan = planGiteeSync({
    triggerEvent: env.TRIGGER_EVENT,
    upstreamEvent: env.UPSTREAM_EVENT,
    headSha: env.HEAD_SHA,
    ...inputs,
  })
  const skipWritten = plan.skip && Boolean(env.GITHUB_ENV)
  if (skipWritten) appendEnv(env.GITHUB_ENV, 'SKIP_SYNC=1\n')
  return { plan, skipWritten, warning: null }
}

// batch256:上传那一步对失败的附件只告警计数,job 照样绿 —— v3.3.7-beta.14 的同步里
// office-kit 被 Gitee 回了 HTTP 400,镜像缺一个附件没人知道。同步做完后必须核对一次。
const VERIFY_REQUIRED_ENV = Object.freeze([
  'TAG',
  'GITHUB_REPOSITORY',
  'GITEE_OWNER',
  'GITEE_REPO',
  'GH_TOKEN',
  'GITEE_TOKEN',
])

/**
 * 工作流最后一步:同步做完后核对镜像里的附件齐不齐,返回 { ok, missing, warning }。
 * 与判定那一步相反,这里取不到数不下「齐全」的结论 —— 核对不了就是没核对(ok=false)。
 * 接线不全(缺环境变量)直接抛错;报错与告警都不带凭证。
 */
export async function runGiteeSyncVerify({ env, fetchImpl = fetch, apiRoots = DEFAULT_API_ROOTS }) {
  const missingEnv = VERIFY_REQUIRED_ENV.filter((name) => !env[name])
  if (missingEnv.length > 0) throw new Error(`缺少环境变量 ${missingEnv.join(' ')}`)
  let inputs
  try {
    inputs = await loadGiteeSyncInputs({
      repo: env.GITHUB_REPOSITORY,
      tag: env.TAG,
      ghToken: env.GH_TOKEN,
      giteeOwner: env.GITEE_OWNER,
      giteeRepo: env.GITEE_REPO,
      giteeToken: env.GITEE_TOKEN,
      fetchImpl,
      apiRoots,
    })
  } catch (error) {
    return { ok: false, missing: [], warning: `镜像里的附件核对不了(${error?.message ?? error})` }
  }
  const missing = missingMirroredAssets(inputs.githubAssets, inputs.giteeAttachmentNames)
  return { ok: missing.length === 0, missing, warning: null }
}
