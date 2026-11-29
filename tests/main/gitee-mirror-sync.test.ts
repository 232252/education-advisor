// =============================================================
// batch 237 — gitee-sync 不再为「没有新发布」的那一轮 Release 工作流重建镜像
//               (scripts/lib/gitee-mirror-sync.mjs)
//
// 缺陷形态:每次往 main 推提交,Release 工作流都会跑一遍;版本已发过时它只解析版本就「成功结束」。
// gitee-sync 监听的是 workflow_run completed —— 以前不管那一轮有没有真的发布,照旧把 Gitee 上的
// Release 删掉重建、把约 70 MB 的 office-kit 重新传一遍(上传这一步实测 54–103 分钟,期间镜像缺附件),后面真正发布了
// 新版本的那次同步还得排队等它。2026-11-29 一上午 main 上推了 6 次,镜像被重建了 6 次。
//
// 契约:要不要重建由 planGiteeSync 一处决定 ——
//   - 手动指定 tag 触发、或 Release 工作流本身是手动触发的(补发):重建;
//   - Release 工作流这一轮跑的提交就是 tag 指向的提交:重建(真发布了);
//   - 其余情况看镜像完不完好:完好就跳过,缺附件就补(上一轮同步失败留下的缺口靠这个自愈)。
// 「哪些附件进镜像」只有 mirroredAssetNames 一处定义;工作流里下载后的清理规则由
// gitee-sync-tag-mirror.test.ts 钉着与它一致。
// =============================================================

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MIRROR_RULE,
  loadGiteeSyncInputs,
  mirroredAssetNames,
  planGiteeSync,
  runGiteeSyncPlan,
  runGiteeSyncVerify,
} from '../../scripts/lib/gitee-mirror-sync.mjs'
import { tempDir } from './helpers/temp-dir'

const MB = 1024 * 1024
/** 一个已经发布过的版本在 GitHub 上的附件(名字与量级照 v3.3.7-beta.11) */
const RELEASED_ASSETS = [
  { name: 'Education-Advisor-arm64.dmg', size: 296_164_055 },
  { name: 'Education-Advisor-arm64.dmg.blockmap', size: 310_563 },
  { name: 'Education-Advisor-arm64.zip', size: 286_069_999 },
  { name: 'Education-Advisor-arm64.zip.blockmap', size: 299_088 },
  { name: 'Education-Advisor-Setup.exe', size: 292_687_133 },
  { name: 'Education-Advisor-Setup.exe.blockmap', size: 305_836 },
  { name: 'Education-Advisor-x64.dmg', size: 300_373_578 },
  { name: 'Education-Advisor-x64.dmg.blockmap', size: 314_833 },
  { name: 'Education-Advisor-x64.zip', size: 290_263_368 },
  { name: 'Education-Advisor-x64.zip.blockmap', size: 304_271 },
  { name: 'Education-Advisor.AppImage', size: 305_938_822 },
  { name: 'Education-Advisor.deb', size: 233_393_384 },
  { name: 'latest-linux.yml', size: 534 },
  { name: 'latest-mac.yml', size: 829 },
  { name: 'latest.yml', size: 359 },
  { name: 'office-kit-win32-x64-0.1.5.zip', size: 69_030_900 },
  { name: 'SHA256SUMS', size: 760 },
]
const MIRRORED = ['SHA256SUMS', 'latest-linux.yml', 'latest-mac.yml', 'latest.yml', 'office-kit-win32-x64-0.1.5.zip']

const TAG_COMMIT = 'c'.repeat(40)
const TAG_OBJECT = 'a'.repeat(40)
const OTHER_COMMIT = 'b'.repeat(40)
const annotated = { objectSha: TAG_OBJECT, commitSha: TAG_COMMIT }

/** 一轮 workflow_run 触发的同步:Release 工作流跑的是 `headSha` */
const afterReleaseRun = (overrides: Partial<Parameters<typeof planGiteeSync>[0]> = {}) =>
  planGiteeSync({
    triggerEvent: 'workflow_run',
    upstreamEvent: 'push',
    headSha: OTHER_COMMIT,
    tag: annotated,
    githubAssets: RELEASED_ASSETS,
    giteeAttachmentNames: MIRRORED,
    ...overrides,
  })

describe('mirroredAssetNames — 哪些附件进 Gitee 镜像', () => {
  it('只留手动下载用得上、且不超单附件上限的:校验和、更新清单、office-kit', () => {
    expect(mirroredAssetNames(RELEASED_ASSETS)).toEqual(MIRRORED)
  })

  it('100MB 整算在限内,多一个字节就不进(免费版单附件上限)', () => {
    const limit = MIRROR_RULE.maxAttachmentBytes
    const names = (size: number) => mirroredAssetNames([{ name: 'pack.bin', size }])
    expect(names(limit)).toEqual(['pack.bin'])
    expect(names(limit + 1)).toEqual([])
  })

  it('规则就是工作流里那几条:差量更新用的与 linux 大包不进', () => {
    expect([...MIRROR_RULE.skipGlobs]).toEqual(['*.blockmap', '*-x64.zip', '*-arm64.zip', '*.AppImage'])
  })
})

describe('planGiteeSync — 这一轮要不要重建镜像', () => {
  it('Release 工作流空跑(版本已发过)、镜像完好:跳过', () => {
    const plan = afterReleaseRun()
    expect(plan.skip).toBe(true)
    expect(plan.missing).toEqual([])
    expect(plan.reason).toContain('没有新发布')
    expect(plan.reason).toContain('workflow_dispatch')
  })

  it('这一轮跑的提交就是 tag 指向的提交(真发布了):重建', () => {
    expect(afterReleaseRun({ headSha: TAG_COMMIT }).skip).toBe(false)
  })

  it('head_sha 给的是 tag 对象而不是它指向的提交时也算真发布(实测给的是提交,对象也认)', () => {
    expect(afterReleaseRun({ headSha: TAG_OBJECT }).skip).toBe(false)
  })

  it('手动指定 tag 触发(补同步):不管镜像完不完好都重建', () => {
    expect(afterReleaseRun({ triggerEvent: 'workflow_dispatch' }).skip).toBe(false)
  })

  it('Release 工作流是手动触发的(补发,重传了安装包):重建', () => {
    expect(afterReleaseRun({ upstreamEvent: 'workflow_dispatch', headSha: TAG_COMMIT }).skip).toBe(false)
  })

  it('没有新发布,但上一轮同步没传完(缺 office-kit):补同步,报错里点名缺的附件', () => {
    const plan = afterReleaseRun({ giteeAttachmentNames: MIRRORED.slice(0, 4) })
    expect(plan.skip).toBe(false)
    expect(plan.missing).toEqual(['office-kit-win32-x64-0.1.5.zip'])
    expect(plan.reason).toContain('office-kit-win32-x64-0.1.5.zip')
  })

  it('没有新发布,但 Gitee 上连 Release 都没有:补同步', () => {
    const plan = afterReleaseRun({ giteeAttachmentNames: [] })
    expect(plan.skip).toBe(false)
    expect(plan.missing).toEqual(MIRRORED)
  })

  it('Gitee 上多出来的附件不算缺口(只看该在的在不在)', () => {
    expect(afterReleaseRun({ giteeAttachmentNames: [...MIRRORED, 'README.txt'] }).skip).toBe(true)
  })

  it('GitHub 上这个 Release 没有可镜像的附件:没有东西可补', () => {
    const plan = afterReleaseRun({ githubAssets: RELEASED_ASSETS.slice(0, 3), giteeAttachmentNames: [] })
    expect(plan.skip).toBe(true)
    expect(plan.missing).toEqual([])
  })
})

// ---- 取数与入口:两边都是假接口,请求按路径匹配,不联网
const API_ROOTS = { github: 'https://github.test', gitee: 'https://gitee.test/api/v5' }
/** 路由按 URL 的路径部分匹配 */
const GITHUB = '/repos/o/r'
const GITEE = '/api/v5/repos/go/gr'
type Route = { path: string; query?: Record<string, string>; body: unknown; status?: number }
const jsonResponse = (route: Route) => new Response(JSON.stringify(route.body), { status: route.status ?? 200 })
const fakeApis = (routes: Route[]) => {
  const calls: URL[] = []
  const fetchImpl = (async (url: string) => {
    const parsed = new URL(url)
    calls.push(parsed)
    const route = routes.find((candidate) => candidate.path === parsed.pathname)
    if (!route) throw new Error(`unexpected request ${parsed.pathname}`)
    for (const [key, value] of Object.entries(route.query ?? {})) {
      if (parsed.searchParams.get(key) !== value) throw new Error(`query ${key}=${parsed.searchParams.get(key)}`)
    }
    return jsonResponse(route)
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}
const REF = { path: `${GITHUB}/git/ref/tags/v9.9.9`, body: { object: { sha: TAG_OBJECT, type: 'tag' } } }
const PEELED = { path: `${GITHUB}/git/tags/${TAG_OBJECT}`, body: { object: { sha: TAG_COMMIT } } }
const RELEASE = { path: `${GITHUB}/releases/tags/v9.9.9`, body: { assets: RELEASED_ASSETS } }
const GITEE_RELEASE = { path: `${GITEE}/releases/tags/v9.9.9`, body: { id: 7 } }
const GITEE_FILES = { path: `${GITEE}/releases/7/attach_files`, query: { per_page: '100' }, body: MIRRORED.map((name) => ({ name })) }
const OPTIONS = {
  repo: 'o/r',
  tag: 'v9.9.9',
  ghToken: 'gh-secret',
  giteeOwner: 'go',
  giteeRepo: 'gr',
  giteeToken: 'gitee-secret',
  apiRoots: API_ROOTS,
}

describe('loadGiteeSyncInputs — 取数', () => {
  it('带注释的 tag 剥一层取到提交;附件与 Gitee 上已有的附件原样带回', async () => {
    const { calls, fetchImpl } = fakeApis([REF, PEELED, RELEASE, GITEE_RELEASE, GITEE_FILES])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs).toEqual({ tag: annotated, githubAssets: RELEASED_ASSETS, giteeAttachmentNames: MIRRORED })
    expect(calls.map((call) => call.pathname)).toEqual([
      REF.path,
      PEELED.path,
      RELEASE.path,
      GITEE_RELEASE.path,
      GITEE_FILES.path,
    ])
  })

  it('轻量 tag 的 ref 就是提交,不再多问一次', async () => {
    const { calls, fetchImpl } = fakeApis([
      { ...REF, body: { object: { sha: TAG_COMMIT, type: 'commit' } } },
      RELEASE,
      GITEE_RELEASE,
      GITEE_FILES,
    ])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs.tag).toEqual({ objectSha: TAG_COMMIT, commitSha: TAG_COMMIT })
    expect(calls.some((call) => call.pathname === PEELED.path)).toBe(false)
  })

  it('Gitee 上还没有这个 Release(404):当作一个附件都没有', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_RELEASE, status: 404, body: { message: '404 Not Found' } }])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs.giteeAttachmentNames).toEqual([])
  })

  it('Gitee 的凭证走查询串,GitHub 的凭证走请求头;查询串里除了凭证与分页没有别的', async () => {
    const { calls, fetchImpl } = fakeApis([REF, PEELED, RELEASE, GITEE_RELEASE, GITEE_FILES])
    await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(calls[0]?.search).toBe('')
    expect(calls[3]?.searchParams.get('access_token')).toBe('gitee-secret')
    expect([...(calls[4]?.searchParams.keys() ?? [])].sort()).toEqual(['access_token', 'per_page'])
  })

  it('GitHub 上没有这个 tag:抛错点名 tag,报错里不带凭证', async () => {
    const { fetchImpl } = fakeApis([{ ...REF, status: 404, body: {} }])
    const failure = loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    await expect(failure).rejects.toThrow(/v9\.9\.9/)
    await expect(failure).rejects.not.toThrow(/gh-secret|gitee-secret/)
  })

  it('接口报错(非 404):抛错带路径与状态码,不带查询串里的凭证', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_RELEASE, status: 502, body: { message: 'bad gateway' } }])
    const failure = loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    await expect(failure).rejects.toThrow(/releases\/tags\/v9\.9\.9.*502/)
    await expect(failure).rejects.not.toThrow(/gitee-secret/)
  })
})

describe('runGiteeSyncPlan — 工作流那一步', () => {
  /** GITHUB_ENV 文件:工作流一开始就建好一个空文件,各步骤往里追加;目录用例结束由助手删 */
  const envFile = () => {
    const file = join(tempDir('ea-gitee-sync-plan-'), 'env')
    writeFileSync(file, '')
    return file
  }

  const ENV = {
    TAG: 'v9.9.9',
    TRIGGER_EVENT: 'workflow_run',
    UPSTREAM_EVENT: 'push',
    HEAD_SHA: OTHER_COMMIT,
    GITHUB_REPOSITORY: 'o/r',
    GITEE_OWNER: 'go',
    GITEE_REPO: 'gr',
    GH_TOKEN: 'gh-secret',
    GITEE_TOKEN: 'gitee-secret',
  }

  it('空跑且镜像完好:往 GITHUB_ENV 写 SKIP_SYNC=1(追加,不覆盖别的步骤写的)', async () => {
    const file = envFile()
    writeFileSync(file, 'TAG=v9.9.9\n')
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, GITEE_RELEASE, GITEE_FILES])
    const result = await runGiteeSyncPlan({ env: { ...ENV, GITHUB_ENV: file }, fetchImpl, apiRoots: API_ROOTS })
    expect(result.plan?.skip).toBe(true)
    expect(result.skipWritten).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('TAG=v9.9.9\nSKIP_SYNC=1\n')
  })

  it('真发布了(或镜像不完整):不写 SKIP_SYNC', async () => {
    const file = envFile()
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, GITEE_RELEASE, { ...GITEE_FILES, body: [] }])
    const result = await runGiteeSyncPlan({ env: { ...ENV, GITHUB_ENV: file }, fetchImpl, apiRoots: API_ROOTS })
    expect(result.plan?.skip).toBe(false)
    expect(result.skipWritten).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('')
  })

  it('接口取不到数:不下「跳过」的结论,照常同步,带一条告警', async () => {
    const file = envFile()
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_RELEASE, status: 502, body: {} }])
    const result = await runGiteeSyncPlan({ env: { ...ENV, GITHUB_ENV: file }, fetchImpl, apiRoots: API_ROOTS })
    expect(result.plan).toBeNull()
    expect(result.skipWritten).toBe(false)
    expect(result.warning).toMatch(/502/)
    expect(result.warning).not.toContain('gitee-secret')
    expect(readFileSync(file, 'utf8')).toBe('')
  })

  it('接线不全(缺环境变量):直接抛错点名,让人看见', async () => {
    const { UPSTREAM_EVENT: _dropped, ...withoutUpstream } = ENV
    const failure = runGiteeSyncPlan({ env: withoutUpstream, fetchImpl: fakeApis([]).fetchImpl, apiRoots: API_ROOTS })
    await expect(failure).rejects.toThrow(/UPSTREAM_EVENT/)
  })

  it('手动指定 tag 触发时没有上游那一轮可比:UPSTREAM_EVENT / HEAD_SHA 为空也算接线齐全', async () => {
    const file = envFile()
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, GITEE_RELEASE, GITEE_FILES])
    const result = await runGiteeSyncPlan({
      env: { ...ENV, TRIGGER_EVENT: 'workflow_dispatch', UPSTREAM_EVENT: '', HEAD_SHA: '', GITHUB_ENV: file },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result.plan?.skip).toBe(false)
    expect(result.skipWritten).toBe(false)
  })

  it('上游那一轮的触发方式与提交,workflow_run 触发时缺一不可', async () => {
    const { HEAD_SHA: _dropped, ...withoutHead } = ENV
    const failure = runGiteeSyncPlan({ env: withoutHead, fetchImpl: fakeApis([]).fetchImpl, apiRoots: API_ROOTS })
    await expect(failure).rejects.toThrow(/HEAD_SHA/)
  })
})

// =============================================================
// batch 256 — 同步做完后核对镜像里的附件齐不齐,缺了就让 job 失败
//               (scripts/lib/gitee-mirror-sync.mjs + scripts/gitee-sync-verify.mjs)
//
// 缺陷形态:上传那一步对失败的附件只 ::warning::、数一个 failed 就过去,job 照样绿。
// 2026-11-30 v3.3.7-beta.14 的同步:office-kit(69 MB,限内)被 Gitee 回了 HTTP 400,
// 四个小文件传完、job 显示成功,镜像里少一个附件没人知道 —— 要等下一次推 main 才靠
// 「镜像不完整 → 补同步」自愈,而那次同样可能悄悄失败。
//
// 契约:runGiteeSyncVerify 取数后给出 { ok, missing }——该在的附件都在才算齐全;
// 接口取不到数时不下「齐全」的结论(ok=false,带 warning、不带凭证)。
// =============================================================

describe('runGiteeSyncVerify — 同步之后核对附件', () => {
  const ENV_FOR_VERIFY = {
    TAG: 'v9.9.9',
    GITHUB_REPOSITORY: 'o/r',
    GITEE_OWNER: 'go',
    GITEE_REPO: 'gr',
    GH_TOKEN: 'gh-secret',
    GITEE_TOKEN: 'gitee-secret',
  }

  it('该在的附件都在:ok,没有缺口', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, GITEE_RELEASE, GITEE_FILES])
    const result = await runGiteeSyncVerify({ env: ENV_FOR_VERIFY, fetchImpl, apiRoots: API_ROOTS })
    expect(result).toEqual({ ok: true, missing: [], warning: null })
  })

  it('office-kit 没传上去:不 ok,缺口点名(beta.14 那次的形状)', async () => {
    const { fetchImpl } = fakeApis([
      REF,
      PEELED,
      RELEASE,
      GITEE_RELEASE,
      { ...GITEE_FILES, body: MIRRORED.slice(0, 4).map((name) => ({ name })) },
    ])
    const result = await runGiteeSyncVerify({ env: ENV_FOR_VERIFY, fetchImpl, apiRoots: API_ROOTS })
    expect(result.ok).toBe(false)
    expect(result.missing).toEqual(['office-kit-win32-x64-0.1.5.zip'])
  })

  it('接口取不到数:不下「齐全」的结论,告警里带状态码、不带凭证', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_RELEASE, status: 502, body: {} }])
    const result = await runGiteeSyncVerify({ env: ENV_FOR_VERIFY, fetchImpl, apiRoots: API_ROOTS })
    expect(result.ok).toBe(false)
    expect(result.warning).toMatch(/502/)
    expect(result.warning).not.toContain('gitee-secret')
    expect(result.warning).not.toContain('gh-secret')
  })

  it('接线不全(缺环境变量):直接抛错点名', async () => {
    const { GITEE_TOKEN: _dropped, ...withoutToken } = ENV_FOR_VERIFY
    const failure = runGiteeSyncVerify({ env: withoutToken, fetchImpl: fakeApis([]).fetchImpl, apiRoots: API_ROOTS })
    await expect(failure).rejects.toThrow(/GITEE_TOKEN/)
  })
})
