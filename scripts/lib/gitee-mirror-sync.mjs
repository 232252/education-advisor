// =============================================================
// Gitee 镜像同步的判定与核对(batch237 / 256 / 259)
//
// 缺陷形态(batch237):每次往 main 推提交,Release 工作流都会跑一遍;版本已发过时它只解析版本就
// 「成功结束」。gitee-sync 监听的是 workflow_run completed —— 不管那一轮有没有真的发布,
// 照旧把 Gitee 上的 Release 删掉重建、把约 70 MB 的 office-kit 重传一遍,后面真正发布了新版本的
// 那次同步还得排队等它。
//
// 做法:要不要重建只看两件事 —— 这一轮有没有新发布、镜像完不完好。
//   - 手动指定 tag 触发,或 Release 工作流本身是手动触发的(补发):重建;
//   - Release 工作流这一轮跑的提交就是 tag 指向的提交:重建(真发布了);
//   - 其余情况(空跑)看镜像:该在的附件都在就跳过,缺了就补。
//
// 缺陷形态(batch256):上传步骤对失败的附件只告警计数,job 照样绿。所以同步做完后要核对一次
// 「该在的附件都在」,缺了或核对不了就让 job 失败。
//
// 缺陷形态(batch259):核对第一次实战就红了,响应体是
//   「验证失败：文件大小已超出仓库附件配额：1 GB」
// Gitee 免费版除了单附件 100MB,还有仓库附件总配额 1 GB;每个 Release 都带一份同版本的 office-kit
// (约 70 MB),发到第 13 份就把配额吃满(实测 1,008,158,060 字节 + 71,935,862 字节被拒)。
// 重试多少次都一样。现在「哪些附件进得了镜像」由 planMirrorAssets 一处决定:
//   ① 差量更新用的、linux 大包:不进;
//   ② 超单附件上限:不进;
//   ③ 别的 Release 上已有同名同大小的文件(office-kit 一个版本在多个版本里是同一份):不重传,描述里给链接;
//   ④ 剩下的按体积从小到大,仓库配额放得下的才进。
// 判定(该不该重建)、筛附件(下载后删掉进不了的)、核对(做完后查缺口)三处看的都是这一份计划。
//
// 契约:
//   - mirroredAssetNames(assets):只按 ①② 过滤的候选(保留给既有用例);
//   - planMirrorAssets({ githubAssets, giteeReleases }):{ expected, skipped: { tooLarge, duplicate, quota } };
//   - loadGiteeMirrorState(...):Gitee 上全部 Release 与附件(本 Release 的单独给);
//   - loadGiteeSyncInputs(...):判定与核对要用的数;
//   - runGiteeSyncPlan({ env }):同步之前 —— 取数、判定、要跳过时往 GITHUB_ENV 追加 SKIP_SYNC=1;
//   - runGiteeSyncAssets({ env, io }):下载之后、建 Release 之前 —— 删掉进不了镜像的附件,写名单与说明;
//   - runGiteeSyncVerify({ env }):最后一步 —— 该在的附件都在才 ok。
// =============================================================

import { appendFileSync } from 'node:fs'
import {
  readdir as promisesReaddir,
  readFile as promisesReadFile,
  rm as promisesRm,
  stat as promisesStat,
  writeFile as promisesWriteFile,
} from 'node:fs/promises'
const MB = 1024 * 1024

/** 哪些附件进 Gitee 镜像。 */
export const MIRROR_RULE = Object.freeze({
  // 只给 GitHub 差量更新用、对手动下载没用的:不进(体积大,控制 Gitee 附件总量)
  skipGlobs: Object.freeze(['*.blockmap', '*-x64.zip', '*-arm64.zip', '*.AppImage']),
  // Gitee 免费版单附件 100MB 上限:超限的不传,Release 描述里追加下载指引
  maxAttachmentBytes: 100 * MB,
  // Gitee 免费版仓库附件总配额 1 GB(batch259,实测是 1024 MiB):放不下的不传
  repoQuotaBytes: 1024 * MB,
  // 「同名同大小就是同一份文件」只对文件名里带版本号的成立(office-kit-win32-x64-0.2.3.zip:一个版本就是
  // 同一份)。latest.yml / SHA256SUMS 每版内容都变、字节数却常常相同 —— batch261(2026-11-30 实战,
  // run 46305986750):batch259 没有这条限制,beta.14 的 5 个附件全被当成重复删掉,镜像上一个都没剩。
  versionedName: /-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\./,
})

const globToRegExp = (glob) =>
  new RegExp(`^${glob.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
const SKIP_PATTERNS = MIRROR_RULE.skipGlobs.map(globToRegExp)

/** 按 ①② 过滤后的候选附件名(按名字排序,与 GitHub 上的排列无关)。 */
export function mirroredAssetNames(assets) {
  return assets
    .filter(({ name, size }) => size <= MIRROR_RULE.maxAttachmentBytes && !SKIP_PATTERNS.some((re) => re.test(name)))
    .map(({ name }) => name)
    .sort()
}

/**
 * 这一轮哪些附件进得了镜像、哪些进不了及原因(唯一的决策处)。
 * giteeReleases:Gitee 上**其它** Release 的附件 —— 它们计入配额占用,也用来认重复;
 * 本 Release 的会被删掉重建,不计入。
 */
export function planMirrorAssets({ githubAssets, giteeReleases = [] }) {
  const tooLarge = []
  const duplicate = []
  const candidates = []
  const holderByKey = new Map()
  let usedBytes = 0
  for (const release of giteeReleases) {
    for (const attachment of release.attachments ?? []) {
      usedBytes += attachment.size
      const key = `${attachment.name}\0${attachment.size}`
      if (!holderByKey.has(key)) holderByKey.set(key, release.tagName)
    }
  }
  for (const asset of githubAssets) {
    if (SKIP_PATTERNS.some((re) => re.test(asset.name))) continue
    if (asset.size > MIRROR_RULE.maxAttachmentBytes) {
      tooLarge.push(asset.name)
      continue
    }
    // 只有文件名带版本号的才敢按「同名同大小」认重复(见 MIRROR_RULE.versionedName)
    const holder = MIRROR_RULE.versionedName.test(asset.name)
      ? holderByKey.get(`${asset.name}\0${asset.size}`)
      : undefined
    if (holder !== undefined) {
      duplicate.push({ name: asset.name, holder })
      continue
    }
    candidates.push(asset)
  }
  // 小的先进:放得下的尽量多
  candidates.sort((a, b) => a.size - b.size || a.name.localeCompare(b.name))
  const expected = []
  const quota = []
  for (const asset of candidates) {
    if (usedBytes + asset.size <= MIRROR_RULE.repoQuotaBytes) {
      usedBytes += asset.size
      expected.push(asset.name)
    } else {
      quota.push(asset.name)
    }
  }
  const byName = (a, b) => a.name.localeCompare(b.name)
  return {
    expected: expected.sort(),
    skipped: {
      tooLarge: tooLarge.sort(),
      duplicate: duplicate.sort(byName),
      quota: quota.sort(),
    },
  }
}

const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 12) : String(sha))

/** 该进镜像、却不在的附件名。 */
export function missingMirroredAssets({ githubAssets, giteeReleases, giteeAttachmentNames }) {
  const present = new Set(giteeAttachmentNames)
  return planMirrorAssets({ githubAssets, giteeReleases }).expected.filter((name) => !present.has(name))
}

/**
 * 这一轮要不要重建镜像。
 * triggerEvent 是 gitee-sync 自己的触发方式,upstreamEvent 是 Release 工作流的触发方式。
 */
export function planGiteeSync({
  triggerEvent,
  upstreamEvent,
  headSha,
  tag,
  githubAssets,
  giteeAttachmentNames,
  giteeReleases = [],
}) {
  const plan = planMirrorAssets({ githubAssets, giteeReleases })
  const missing = plan.expected.filter((name) => !new Set(giteeAttachmentNames).has(name))
  const mirrorState =
    missing.length === 0 ? 'Gitee 镜像完好' : `Gitee 镜像不完整(缺 ${missing.join(' ')})`
  const base = { missing, skipped: plan.skipped }
  if (triggerEvent !== 'workflow_run') {
    return { ...base, skip: false, reason: `手动指定 tag 触发(补同步):重建镜像。${mirrorState}` }
  }
  if (upstreamEvent !== 'push') {
    return {
      ...base,
      skip: false,
      reason: `Release 工作流是手动触发的(${upstreamEvent},补发):安装包重传过,镜像跟着重建。${mirrorState}`,
    }
  }
  // 推 tag 触发的那一轮,head_sha 实测就是 tag 指向的提交(v3.3.7-beta.5 / beta.6 那几次的 run);
  // tag 对象也认,免得口径变了把真发布判成空跑
  if (headSha === tag.commitSha || headSha === tag.objectSha) {
    return {
      ...base,
      skip: false,
      reason: `Release 工作流这一轮发布的提交 ${short(headSha)} 就是 tag 指向的提交:同步。${mirrorState}`,
    }
  }
  const idle = `Release 工作流这一轮没有新发布(跑的是 ${short(headSha)},tag 指向 ${short(tag.commitSha)})`
  if (missing.length > 0) return { ...base, skip: false, reason: `${idle},但 ${mirrorState}:补同步。` }
  return {
    ...base,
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
/** Gitee Release 列表的分页上限(每页 100):这个仓库现在 20 多个 Release,留两个数量级 */
const MAX_RELEASE_PAGES = 10

/**
 * 对 Gitee 接口的节奏。Gitee 不公布限流口径(匿名请求几十次就被 403 Rate Limit Exceeded),
 * 所以串行、请求之间留间隔、被 403 / 429 拒了退避重试。
 */
export const DEFAULT_PACING = Object.freeze({
  betweenCallsMs: 300,
  retryDelaysMs: Object.freeze([2000, 6000]),
})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * GET 一个 JSON 接口。404 返回 null(调用方决定算不算异常);403 / 429 按 pacing 退避重试;
 * 其它非 2xx 抛错,报错只带路径不带查询串(Gitee 的凭证在查询串里)。
 */
export async function fetchJson(
  url,
  { token, fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS, pacing = DEFAULT_PACING } = {},
) {
  const { pathname } = new URL(url)
  for (let attempt = 0; ; attempt++) {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'ea-gitee-sync', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status === 404) return null
    if ((response.status === 403 || response.status === 429) && attempt < pacing.retryDelaysMs.length) {
      await sleep(pacing.retryDelaysMs[attempt])
      continue
    }
    if (!response.ok) throw new Error(`${pathname} 返回 HTTP ${response.status}`)
    return response.json()
  }
}

const normalizeAttachment = ({ name, size }) => ({ name, size: Number(size) || 0 })

const makeGiteeFetcher = (giteeOwner, giteeRepo, giteeToken, fetchImpl, apiRoots, pacing) => (path) => {
  const url = new URL(`${apiRoots.gitee}/repos/${giteeOwner}/${giteeRepo}/${path}`)
  // Gitee v5 的凭证走查询串,与本工作流其它步骤一致;不进日志
  if (giteeToken) url.searchParams.set('access_token', giteeToken)
  return fetchJson(url.href, { fetchImpl, pacing })
}

/**
 * Gitee 上镜像的现状:全部 Release 与各自的附件。
 * own 是本 tag 的 Release(没有则 null);giteeReleases 是其余的 —— 计入配额占用、也用来认重复。
 * includeOthers 为 false 时只取本 Release 的附件(两次请求):核对那一步拿筛附件留下的名单时够用。
 */
export async function loadGiteeMirrorState({
  tag,
  giteeOwner,
  giteeRepo,
  giteeToken,
  fetchImpl = fetch,
  apiRoots = DEFAULT_API_ROOTS,
  pacing = DEFAULT_PACING,
  includeOthers = true,
}) {
  const gitee = makeGiteeFetcher(giteeOwner, giteeRepo, giteeToken, fetchImpl, apiRoots, pacing)
  const releases = []
  for (let page = 1; page <= MAX_RELEASE_PAGES; page++) {
    const batch = await gitee(`releases?per_page=100&page=${page}`)
    if (!Array.isArray(batch) || batch.length === 0) break
    releases.push(...batch)
    if (batch.length < 100) break
  }
  const withFiles = async (release) => ({
    tagName: release.tag_name,
    attachments: ((await gitee(`releases/${release.id}/attach_files?per_page=100`)) ?? []).map(normalizeAttachment),
  })
  const own = releases.find((release) => release.tag_name === tag) ?? null
  if (!includeOthers) return { own: own ? await withFiles(own) : null, giteeReleases: [] }
  const giteeReleases = []
  for (const release of releases) {
    if (release === own) continue
    if (giteeReleases.length > 0) await sleep(pacing.betweenCallsMs)
    giteeReleases.push(await withFiles(release))
  }
  return { own: own ? await withFiles(own) : null, giteeReleases }
}

/**
 * 取判定与核对要用的数:tag 指向的提交(带注释的 tag 剥一层)、GitHub 上的附件、Gitee 上镜像的现状。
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
  pacing = DEFAULT_PACING,
}) {
  const encodedTag = encodeURIComponent(tag)
  const github = (path) =>
    fetchJson(`${apiRoots.github}/repos/${repo}/${path}`, { token: ghToken, fetchImpl, pacing })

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
  const mirror = await loadGiteeMirrorState({ tag, giteeOwner, giteeRepo, giteeToken, fetchImpl, apiRoots, pacing })
  return {
    tag: { objectSha: ref.object.sha, commitSha },
    githubAssets: release.assets.map(({ name, size }) => ({ name, size })),
    giteeAttachmentNames: (mirror.own?.attachments ?? []).map(({ name }) => name),
    giteeReleases: mirror.giteeReleases,
  }
}

const REQUIRED_ENV = Object.freeze(['TAG', 'TRIGGER_EVENT', 'GITHUB_REPOSITORY', 'GITEE_OWNER', 'GITEE_REPO'])
/** 只有 Release 工作流触发的那一轮才有「上游那一轮」可比;手动指定 tag 触发时这两项为空 */
const REQUIRED_AFTER_RELEASE_RUN = Object.freeze(['UPSTREAM_EVENT', 'HEAD_SHA'])

/**
 * 工作流「判定」那一步:取数 → 判定 → 要跳过时往 GITHUB_ENV 追加 SKIP_SYNC=1。
 * 接口取不到数时不下「跳过」的结论:照常同步,带一条告警返回。接线不全(缺环境变量)直接抛错。
 * 取到的镜像现状写进 env.GITEE_SYNC_CACHE(一个文件),筛附件那一步接着用 —— 少扫一遍 Gitee。
 */
export async function runGiteeSyncPlan({
  env,
  fetchImpl = fetch,
  apiRoots = DEFAULT_API_ROOTS,
  pacing = DEFAULT_PACING,
  appendEnv = appendFileSync,
  writeFile = (file, data) => promisesWriteFile(file, data),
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
      pacing,
    })
  } catch (error) {
    return {
      plan: null,
      skipWritten: false,
      warning: `镜像要不要重建判断不了(${error?.message ?? error}),这一轮照常同步`,
    }
  }
  if (env.GITEE_SYNC_CACHE) {
    // 写不进去不算错:筛附件那一步找不到缓存会自己再扫一遍
    try {
      await writeFile(
        env.GITEE_SYNC_CACHE,
        JSON.stringify({
          tag: env.TAG,
          giteeReleases: inputs.giteeReleases,
          // 同步前本 Release 已有的附件:末尾核对拿它当一道与计划无关的保险(batch261)
          ownAttachmentNames: inputs.giteeAttachmentNames,
        }),
      )
    } catch {
      // 下一步自己扫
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

const giteeDownloadUrl = (giteeOwner, giteeRepo, tagName, name) =>
  `https://gitee.com/${giteeOwner}/${giteeRepo}/releases/download/${tagName}/${name}`

/**
 * 写进 Gitee Release 描述的说明:每个进不了镜像的附件一句人话。
 * 不用反引号与 $:工作流把它放进未加引号的 heredoc,那里面反引号是命令替换。
 */
export function buildSkippedNote({ tooLarge = [], duplicate = [], quota = [] }, { giteeOwner, giteeRepo }) {
  const lines = []
  if (tooLarge.length > 0) lines.push(`- 超出 Gitee 单附件上限（100MB）：${tooLarge.join('、')}`)
  for (const { name, holder } of duplicate) {
    lines.push(
      `- 与 ${holder} 上的是同一份文件，不重复上传：${name}（下载：${giteeDownloadUrl(giteeOwner, giteeRepo, holder, name)}）`,
    )
  }
  if (quota.length > 0) lines.push(`- Gitee 仓库附件配额（1GB）已满，放不下：${quota.join('、')}`)
  return lines.join('\n')
}

/** 筛附件那一步用的文件操作(默认真读写;用例里换成内存实现) */
const defaultIo = {
  readdir: (dir) => promisesReaddir(dir),
  isFile: async (file) => (await promisesStat(file)).isFile(),
  stat: async (file) => (await promisesStat(file)).size,
  remove: (file) => promisesRm(file, { force: true }),
  readFile: (file) => promisesReadFile(file, 'utf8'),
}

const ASSETS_REQUIRED_ENV = Object.freeze(['TAG', 'GITEE_OWNER', 'GITEE_REPO', 'GITEE_TOKEN', 'GITHUB_ENV'])

/** 判定那一步留下的镜像现状(同一个 tag 才用;读不到、解析不了都当作没有) */
async function readMirrorCache(io, file, tag) {
  if (!file) return null
  try {
    const cached = JSON.parse(await io.readFile(file))
    if (cached?.tag !== tag || !Array.isArray(cached?.giteeReleases)) return null
    return { giteeReleases: cached.giteeReleases, ownAttachmentNames: cached.ownAttachmentNames ?? [] }
  } catch {
    return null
  }
}

/**
 * 工作流「筛附件」那一步(下载之后、建 Release 之前):按计划删掉进不了镜像的文件,
 * 把名单与说明写进 GITHUB_ENV(SKIPPED_ASSETS / MIRROR_SKIPPED_* / SKIPPED_NOTE / MIRROR_EXPECTED)。
 * 镜像现状优先用判定那一步留下的缓存,没有再自己扫 Gitee。
 * 读不到 Gitee 的现状直接抛错让这一步失败 —— 这时还没动镜像,停下来是安全的。
 */
export async function runGiteeSyncAssets({
  env,
  io = defaultIo,
  fetchImpl = fetch,
  apiRoots = DEFAULT_API_ROOTS,
  pacing = DEFAULT_PACING,
  appendEnv = appendFileSync,
}) {
  const missingEnv = ASSETS_REQUIRED_ENV.filter((name) => !env[name])
  if (missingEnv.length > 0) throw new Error(`缺少环境变量 ${missingEnv.join(' ')}`)
  const dir = env.GITEE_SYNC_ASSETS_DIR ?? 'assets'
  const local = []
  for (const name of (await io.readdir(dir)).sort()) {
    const file = `${dir}/${name}`
    if (await io.isFile(file)) local.push({ name, size: await io.stat(file) })
  }
  const cached = await readMirrorCache(io, env.GITEE_SYNC_CACHE, env.TAG)
  const giteeReleases =
    cached?.giteeReleases ??
    (
      await loadGiteeMirrorState({
        tag: env.TAG,
        giteeOwner: env.GITEE_OWNER,
        giteeRepo: env.GITEE_REPO,
        giteeToken: env.GITEE_TOKEN,
        fetchImpl,
        apiRoots,
        pacing,
      })
    ).giteeReleases
  const plan = planMirrorAssets({ githubAssets: local, giteeReleases })
  const keep = new Set(plan.expected)
  const removed = []
  for (const asset of local) {
    if (keep.has(asset.name)) continue
    await io.remove(`${dir}/${asset.name}`)
    removed.push(asset.name)
  }
  // 下载步骤的预检已经把超单附件上限的删了(名字记在 SKIPPED_ASSETS),这里并进同一份名单
  const prechecked = (env.SKIPPED_ASSETS ?? '').split(/\s+/).filter(Boolean)
  const { tooLarge, duplicate, quota } = plan.skipped
  const duplicateNames = duplicate.map(({ name }) => name)
  appendEnv(env.GITHUB_ENV, [
    `SKIPPED_ASSETS=${[...new Set([...prechecked, ...tooLarge, ...duplicateNames, ...quota])].join(' ')}`,
    `MIRROR_SKIPPED_DUPLICATE=${duplicateNames.join(' ')}`,
    `MIRROR_SKIPPED_QUOTA=${quota.join(' ')}`,
    // 留下要传的名单:末尾核对照它查,不必再扫一遍全部 Release
    `MIRROR_EXPECTED=${plan.expected.join(' ')}`,
    // 同步前本 Release 已有的附件:末尾核对拿它当一道与计划无关的保险
    `MIRROR_BEFORE=${(cached?.ownAttachmentNames ?? []).join(' ')}`,
    'SKIPPED_NOTE<<EA_SKIPPED_NOTE',
    buildSkippedNote({ tooLarge: [...prechecked, ...tooLarge], duplicate, quota }, {
      giteeOwner: env.GITEE_OWNER,
      giteeRepo: env.GITEE_REPO,
    }),
    'EA_SKIPPED_NOTE',
    '',
  ].join('\n'))
  return { plan, removed }
}

const VERIFY_REQUIRED_ENV = Object.freeze(['TAG', 'GITEE_OWNER', 'GITEE_REPO', 'GITEE_TOKEN'])
const VERIFY_REQUIRED_WITHOUT_RECORDED = Object.freeze(['GITHUB_REPOSITORY', 'GH_TOKEN'])

/**
 * 工作流最后一步:同步做完后核对镜像里的附件齐不齐,返回 { ok, missing, skipped, warning }。
 * 「齐」按同一份计划算:进不了镜像的(超限 / 重复 / 配额)不算缺口,但随结果带出去给汇总看。
 * 筛附件那一步留下名单(MIRROR_EXPECTED)时照名单查,只读本 Release 的附件(两次请求);
 * 没有名单(单独核对)才从头算计划。
 * 另有一道与计划无关的保险(batch261):同步前本 Release 上已有的附件(MIRROR_BEFORE)里,
 * 文件名不带版本号的,同步后必须还在 —— 计划本身错了也得红
 * (2026-11-30 实战:计划把 4 个小文件当重复,核对按同一份计划判了齐全,镜像上一个附件都没剩)。
 * 与判定那一步相反,这里取不到数不下「齐全」的结论 —— 核对不了就是没核对(ok=false)。
 * 接线不全(缺环境变量)直接抛错;报错与告警都不带凭证。
 */
export async function runGiteeSyncVerify({
  env,
  fetchImpl = fetch,
  apiRoots = DEFAULT_API_ROOTS,
  pacing = DEFAULT_PACING,
}) {
  const names = (value) => (value ?? '').split(/\s+/).filter(Boolean)
  const recorded = names(env.MIRROR_EXPECTED)
  const before = names(env.MIRROR_BEFORE)
  const required =
    recorded.length > 0 || before.length > 0
      ? VERIFY_REQUIRED_ENV
      : [...VERIFY_REQUIRED_ENV, ...VERIFY_REQUIRED_WITHOUT_RECORDED]
  const missingEnv = required.filter((name) => !env[name])
  if (missingEnv.length > 0) throw new Error(`缺少环境变量 ${missingEnv.join(' ')}`)
  const gitee = { giteeOwner: env.GITEE_OWNER, giteeRepo: env.GITEE_REPO, giteeToken: env.GITEE_TOKEN }
  const mirrorArgs = { ...gitee, tag: env.TAG, fetchImpl, apiRoots, pacing }
  if (recorded.length > 0 || before.length > 0) {
    let own
    try {
      own = (await loadGiteeMirrorState({ ...mirrorArgs, includeOthers: false })).own
    } catch (error) {
      return { ok: false, missing: [], skipped: null, warning: `镜像里的附件核对不了(${error?.message ?? error})` }
    }
    const present = new Set((own?.attachments ?? []).map(({ name }) => name))
    const missing = [
      ...recorded.filter((name) => !present.has(name)),
      ...before.filter((name) => !MIRROR_RULE.versionedName.test(name) && !present.has(name)),
    ]
    return { ok: missing.length === 0, missing: [...new Set(missing)].sort(), skipped: null, warning: null }
  }
  let inputs
  try {
    inputs = await loadGiteeSyncInputs({ repo: env.GITHUB_REPOSITORY, tag: env.TAG, ghToken: env.GH_TOKEN, ...gitee, fetchImpl, apiRoots, pacing })
  } catch (error) {
    return { ok: false, missing: [], skipped: null, warning: `镜像里的附件核对不了(${error?.message ?? error})` }
  }
  const missing = missingMirroredAssets(inputs)
  return { ok: missing.length === 0, missing, skipped: planMirrorAssets(inputs).skipped, warning: null }
}
