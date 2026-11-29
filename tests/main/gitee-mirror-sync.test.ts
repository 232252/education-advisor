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
  DEFAULT_PACING,
  MIRROR_RULE,
  buildSkippedNote,
  fetchJson,
  loadGiteeSyncInputs,
  mirroredAssetNames,
  missingMirroredAssets,
  planGiteeSync,
  planMirrorAssets,
  runGiteeSyncAssets,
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
/** 路由按路径 + 声明的查询参数匹配(没声明参数的路由对查询串不设限;batch259 起列表要分页) */
const fakeApis = (routes: Route[]) => {
  const calls: URL[] = []
  const fetchImpl = (async (url: string) => {
    const parsed = new URL(url)
    calls.push(parsed)
    const route = routes.find(
      (candidate) =>
        candidate.path === parsed.pathname &&
        Object.entries(candidate.query ?? {}).every(([key, value]) => parsed.searchParams.get(key) === value),
    )
    if (!route) throw new Error(`unexpected request ${parsed.pathname}${parsed.search}`)
    return jsonResponse(route)
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}
const REF = { path: `${GITHUB}/git/ref/tags/v9.9.9`, body: { object: { sha: TAG_OBJECT, type: 'tag' } } }
const PEELED = { path: `${GITHUB}/git/tags/${TAG_OBJECT}`, body: { object: { sha: TAG_COMMIT } } }
const RELEASE = { path: `${GITHUB}/releases/tags/v9.9.9`, body: { assets: RELEASED_ASSETS } }
// batch259:Gitee 的现状从「全部 Release + 各自附件」来 —— 配额占用与同名同大小的重复都要看别的 Release
const OWN_RELEASE = { id: 7, tag_name: 'v9.9.9' }
const OTHER_RELEASE = { id: 6, tag_name: 'v9.9.8' }
const GITEE_LIST = { path: `${GITEE}/releases`, query: { per_page: '100', page: '1' }, body: [OTHER_RELEASE, OWN_RELEASE] }
const GITEE_FILES = { path: `${GITEE}/releases/7/attach_files`, query: { per_page: '100' }, body: MIRRORED.map((name) => ({ name })) }
const GITEE_OTHER_FILES = { path: `${GITEE}/releases/6/attach_files`, query: { per_page: '100' }, body: [] }
const GITEE_ROUTES: Route[] = [GITEE_LIST, GITEE_FILES, GITEE_OTHER_FILES]
const OTHER_MIRROR = { tagName: 'v9.9.8', attachments: [] }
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
  it('带注释的 tag 剥一层取到提交;GitHub 附件、本 Release 的附件、其余 Release 的附件分开带回', async () => {
    const { calls, fetchImpl } = fakeApis([REF, PEELED, RELEASE, ...GITEE_ROUTES])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs).toEqual({
      tag: annotated,
      githubAssets: RELEASED_ASSETS,
      giteeAttachmentNames: MIRRORED,
      giteeReleases: [OTHER_MIRROR],
    })
    expect(calls.map((call) => call.pathname)).toEqual([
      REF.path,
      PEELED.path,
      RELEASE.path,
      GITEE_LIST.path,
      GITEE_OTHER_FILES.path,
      GITEE_FILES.path,
    ])
  })

  it('轻量 tag 的 ref 就是提交,不再多问一次', async () => {
    const { calls, fetchImpl } = fakeApis([
      { ...REF, body: { object: { sha: TAG_COMMIT, type: 'commit' } } },
      RELEASE,
      ...GITEE_ROUTES,
    ])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs.tag).toEqual({ objectSha: TAG_COMMIT, commitSha: TAG_COMMIT })
    expect(calls.some((call) => call.pathname === PEELED.path)).toBe(false)
  })

  it('Gitee 上还没有这个 Release(列表里没有):本 Release 的附件当作空,其余的照常带回', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_LIST, body: [OTHER_RELEASE] }, GITEE_OTHER_FILES])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs.giteeAttachmentNames).toEqual([])
    expect(inputs.giteeReleases).toEqual([OTHER_MIRROR])
  })

  it('Release 列表翻页:第一页给满 100 个才问第二页', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, tag_name: `v0.${i}` }))
    const { calls, fetchImpl } = fakeApis([
      REF,
      PEELED,
      RELEASE,
      { ...GITEE_LIST, body: firstPage },
      { ...GITEE_LIST, query: { per_page: '100', page: '2' }, body: [] },
      ...firstPage.map((r) => ({ ...GITEE_OTHER_FILES, path: `${GITEE}/releases/${r.id}/attach_files`, body: [] })),
    ])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs.giteeReleases).toHaveLength(100)
    expect(calls.filter((call) => call.pathname === GITEE_LIST.path).map((call) => call.searchParams.get('page'))).toEqual(['1', '2'])
  })

  it('附件的 size 是字符串也按字节算', async () => {
    const { fetchImpl } = fakeApis([
      REF,
      PEELED,
      RELEASE,
      GITEE_LIST,
      GITEE_FILES,
      { ...GITEE_OTHER_FILES, body: [{ name: 'SHA256SUMS', size: '760' }, { name: 'x', size: 'not-a-number' }] },
    ])
    const inputs = await loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    expect(inputs.giteeReleases[0]?.attachments).toEqual([
      { name: 'SHA256SUMS', size: 760 },
      { name: 'x', size: 0 },
    ])
  })

  it('Gitee 的凭证走查询串,GitHub 的凭证走请求头;查询串里除了凭证与分页没有别的', async () => {
    const { calls, fetchImpl } = fakeApis([REF, PEELED, RELEASE, ...GITEE_ROUTES])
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
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_LIST, status: 502, body: { message: 'bad gateway' } }])
    const failure = loadGiteeSyncInputs({ ...OPTIONS, fetchImpl })
    await expect(failure).rejects.toThrow(/gr\/releases 返回 HTTP 502/)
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
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, ...GITEE_ROUTES])
    const result = await runGiteeSyncPlan({ env: { ...ENV, GITHUB_ENV: file }, fetchImpl, apiRoots: API_ROOTS })
    expect(result.plan?.skip).toBe(true)
    expect(result.skipWritten).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('TAG=v9.9.9\nSKIP_SYNC=1\n')
  })

  it('真发布了(或镜像不完整):不写 SKIP_SYNC', async () => {
    const file = envFile()
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, GITEE_LIST, { ...GITEE_FILES, body: [] }, GITEE_OTHER_FILES])
    const result = await runGiteeSyncPlan({ env: { ...ENV, GITHUB_ENV: file }, fetchImpl, apiRoots: API_ROOTS })
    expect(result.plan?.skip).toBe(false)
    expect(result.skipWritten).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('')
  })

  it('接口取不到数:不下「跳过」的结论,照常同步,带一条告警', async () => {
    const file = envFile()
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_LIST, status: 502, body: {} }])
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
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, ...GITEE_ROUTES])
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

  it('该在的附件都在:ok,没有缺口;进不了镜像的那几类随结果带出去', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, ...GITEE_ROUTES])
    const result = await runGiteeSyncVerify({ env: ENV_FOR_VERIFY, fetchImpl, apiRoots: API_ROOTS })
    expect(result).toEqual({
      ok: true,
      missing: [],
      skipped: { tooLarge: TOO_LARGE, duplicate: [], quota: [] },
      warning: null,
    })
  })

  it('office-kit 没传上去:不 ok,缺口点名(beta.14 那次的形状)', async () => {
    const { fetchImpl } = fakeApis([
      REF,
      PEELED,
      RELEASE,
      GITEE_LIST,
      GITEE_OTHER_FILES,
      { ...GITEE_FILES, body: MIRRORED.slice(0, 4).map((name) => ({ name })) },
    ])
    const result = await runGiteeSyncVerify({ env: ENV_FOR_VERIFY, fetchImpl, apiRoots: API_ROOTS })
    expect(result.ok).toBe(false)
    expect(result.missing).toEqual(['office-kit-win32-x64-0.1.5.zip'])
  })

  it('office-kit 进不了镜像(别的 Release 上已有同一份):不算缺口,ok 并在 skipped 里点名', async () => {
    const kit = RELEASED_ASSETS.find((a) => a.name.startsWith('office-kit'))!
    const { fetchImpl } = fakeApis([
      REF,
      PEELED,
      RELEASE,
      GITEE_LIST,
      { ...GITEE_OTHER_FILES, body: [{ name: kit.name, size: String(kit.size) }] },
      { ...GITEE_FILES, body: MIRRORED.slice(0, 4).map((name) => ({ name })) },
    ])
    const result = await runGiteeSyncVerify({ env: ENV_FOR_VERIFY, fetchImpl, apiRoots: API_ROOTS })
    expect(result.ok).toBe(true)
    expect(result.skipped?.duplicate).toEqual([{ name: kit.name, holder: 'v9.9.8' }])
  })

  it('接口取不到数:不下「齐全」的结论,告警里带状态码、不带凭证', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, { ...GITEE_LIST, status: 502, body: {} }])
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

// =============================================================
// batch 259 — 仓库附件总配额与同名同大小的重复
//               (scripts/lib/gitee-mirror-sync.mjs + scripts/gitee-sync-assets.mjs)
//
// 缺陷形态:batch256 的核对第一次实战就红,响应体是「验证失败：文件大小已超出仓库附件配额：1 GB」。
// Gitee 免费版除了单附件 100MB,还有仓库附件总配额 1 GB;每个 Release 都带一份同版本的 office-kit,
// 发到第 13 份就把配额吃满 —— 重试多少次都一样,而同一个文件在镜像上已经有两份。
// 契约:哪些附件进得了镜像由 planMirrorAssets 一处决定,判定 / 筛附件 / 核对三处看同一份计划:
//   - 超单附件上限 → tooLarge;别的 Release 上已有同名同大小 → duplicate(记下在哪个 Release);
//     剩下的从小到大、配额放得下才进,放不下 → quota;进的 → expected;
//   - 筛附件那一步删掉进不了的,名单与说明写进 GITHUB_ENV;读不到 Gitee 现状就失败(镜像还没动)。
// =============================================================

const KIT = RELEASED_ASSETS.find((a) => a.name.startsWith('office-kit'))!
/** 进得了镜像的小文件(按名字排序,与计划的 expected 同序) */
const SMALL_NAMES = MIRRORED.filter((name) => name !== KIT.name)
const TOO_LARGE = ['Education-Advisor-Setup.exe', 'Education-Advisor-arm64.dmg', 'Education-Advisor-x64.dmg', 'Education-Advisor.deb']
const MIRROR_OF = (tagName: string, attachments: Array<{ name: string; size: number }>) => ({ tagName, attachments })

describe('planMirrorAssets — 哪些附件进得了镜像', () => {
  it('镜像是空的:小文件与 office-kit 都进(差量文件不进候选),大包记进 tooLarge;按名字排序', () => {
    const plan = planMirrorAssets({ githubAssets: RELEASED_ASSETS, giteeReleases: [] })
    expect(plan).toEqual({ expected: MIRRORED, skipped: { tooLarge: TOO_LARGE, duplicate: [], quota: [] } })
  })

  it('别的 Release 上已有同名同大小的文件:不重传,记下在哪个 Release', () => {
    const plan = planMirrorAssets({
      githubAssets: RELEASED_ASSETS,
      giteeReleases: [MIRROR_OF('v9.9.8', [{ name: KIT.name, size: KIT.size }])],
    })
    expect(plan.expected).toEqual(SMALL_NAMES)
    expect(plan.skipped.duplicate).toEqual([{ name: KIT.name, holder: 'v9.9.8' }])
  })

  // batch261(2026-11-30 实战,run 46305986750):beta.14 的 latest.yml / SHA256SUMS 与 beta.13 上的同名、
  // 字节数也相同(版本号 beta.13 → beta.14 长度一样),被 batch259 的规则当成「同一份」——
  // 筛附件那一步把 5 个文件全删了,镜像上 beta.14 一个附件都没剩,核对还按同一份(错的)计划判了齐全。
  it('文件名里不带版本号的(latest.yml / SHA256SUMS):同名同大小也不算重复 —— 每版内容都变,只是长度常常相同', () => {
    const sizeOf = (name: string) => RELEASED_ASSETS.find((a) => a.name === name)!.size
    const plan = planMirrorAssets({
      githubAssets: RELEASED_ASSETS,
      giteeReleases: [MIRROR_OF('v9.9.13', [...SMALL_NAMES, KIT.name].map((name) => ({ name, size: sizeOf(name) })))],
    })
    expect(plan.skipped.duplicate).toEqual([{ name: KIT.name, holder: 'v9.9.13' }])
    expect(plan.expected).toEqual(SMALL_NAMES)
  })

  it('「带版本号」的口径:office-kit 这种算;更新清单、校验和、安装包不算', () => {
    const { versionedName } = MIRROR_RULE
    expect(versionedName.test('office-kit-win32-x64-0.2.3.zip')).toBe(true)
    expect(versionedName.test('foo-3.3.7-beta.14.zip')).toBe(true)
    expect(versionedName.test('latest.yml')).toBe(false)
    expect(versionedName.test('latest-linux.yml')).toBe(false)
    expect(versionedName.test('SHA256SUMS')).toBe(false)
    expect(versionedName.test('Education-Advisor-Setup.exe')).toBe(false)
  })

  it('同名但大小不同(同一版本名重新打包过):不算重复,照常进', () => {
    const plan = planMirrorAssets({
      githubAssets: RELEASED_ASSETS,
      giteeReleases: [MIRROR_OF('v9.9.8', [{ name: KIT.name, size: KIT.size + 1 }])],
    })
    expect(plan.skipped.duplicate).toEqual([])
    expect(plan.expected).toEqual(MIRRORED)
  })

  it('同一份文件在多个 Release 上:holder 记第一个遇到的', () => {
    const plan = planMirrorAssets({
      githubAssets: RELEASED_ASSETS,
      giteeReleases: [MIRROR_OF('v9.9.8', [{ name: KIT.name, size: KIT.size }]), MIRROR_OF('v9.9.7', [{ name: KIT.name, size: KIT.size }])],
    })
    expect(plan.skipped.duplicate).toEqual([{ name: KIT.name, holder: 'v9.9.8' }])
  })

  it('仓库配额放不下:小的先进,放不下的进 quota(beta.14 那次的形状:已用 961.5 MiB,再放一份 office-kit 就超 1 GiB)', () => {
    const used = 1_008_158_060
    const plan = planMirrorAssets({
      githubAssets: RELEASED_ASSETS,
      giteeReleases: [MIRROR_OF('v9.9.13', [{ name: 'old-a.zip', size: used - 1_000 }, { name: 'old-b.zip', size: 1_000 }])],
    })
    expect(MIRROR_RULE.repoQuotaBytes).toBe(1024 * MB)
    expect(used + KIT.size).toBeGreaterThan(MIRROR_RULE.repoQuotaBytes)
    expect(plan.skipped.quota).toEqual([KIT.name])
    expect(plan.expected).toEqual(SMALL_NAMES)
  })

  it('差一点点放得下就不算超:恰好到 1 GiB 的边界算进', () => {
    const smallBytes = SMALL_NAMES.reduce((sum, name) => sum + RELEASED_ASSETS.find((a) => a.name === name)!.size, 0)
    const rest = MIRROR_RULE.repoQuotaBytes - KIT.size - smallBytes
    const plan = planMirrorAssets({
      githubAssets: RELEASED_ASSETS,
      giteeReleases: [MIRROR_OF('v9.9.13', [{ name: 'old.zip', size: rest }])],
    })
    expect(plan.expected).toEqual(MIRRORED)
    expect(plan.skipped.quota).toEqual([])
  })

  it('差量更新文件与大包不进候选:大包记进 tooLarge,差量文件哪儿都不记', () => {
    const plan = planMirrorAssets({ githubAssets: RELEASED_ASSETS, giteeReleases: [] })
    expect(plan.skipped.tooLarge).toEqual(TOO_LARGE)
    expect(plan.expected.some((name) => /\.(blockmap|AppImage)$/.test(name) || /-(x64|arm64)\.zip$/.test(name))).toBe(false)
  })
})

describe('planGiteeSync — 进不了镜像的不算缺口', () => {
  it('空跑、小文件都在、office-kit 在别的 Release 上已有:镜像算完好,跳过', () => {
    const plan = afterReleaseRun({
      giteeAttachmentNames: SMALL_NAMES,
      giteeReleases: [MIRROR_OF('v9.9.8', [{ name: KIT.name, size: KIT.size }])],
    })
    expect(plan.skip).toBe(true)
    expect(plan.missing).toEqual([])
  })
})

describe('missingMirroredAssets — 缺口按同一份计划算', () => {
  it('进不了镜像的不在缺口里', () => {
    expect(
      missingMirroredAssets({
        githubAssets: RELEASED_ASSETS,
        giteeAttachmentNames: SMALL_NAMES,
        giteeReleases: [MIRROR_OF('v9.9.8', [{ name: KIT.name, size: KIT.size }])],
      }),
    ).toEqual([])
  })
})

// ---- 筛附件那一步:文件系统换成内存实现,接口还是假的
const memIo = (sizes: Record<string, number>) => {
  const store = new Map(Object.entries(sizes))
  const name = (file: string) => file.replace(/^assets\//, '')
  return {
    store,
    readdir: async () => [...store.keys()],
    isFile: async (file: string) => store.has(name(file)),
    stat: async (file: string) => store.get(name(file)) ?? 0,
    remove: async (file: string) => {
      store.delete(name(file))
    },
  }
}
const localSizes = () => Object.fromEntries(MIRRORED.map((n) => [n, RELEASED_ASSETS.find((a) => a.name === n)!.size]))
const ENV_FOR_ASSETS = {
  TAG: 'v9.9.9',
  GITEE_OWNER: 'go',
  GITEE_REPO: 'gr',
  GITEE_TOKEN: 'gitee-secret',
  SKIPPED_ASSETS: '',
}

describe('runGiteeSyncAssets — 下载之后、建 Release 之前筛一遍', () => {
  const envFile = () => {
    const file = join(tempDir('ea-gitee-sync-assets-'), 'env')
    writeFileSync(file, '')
    return file
  }

  it('别的 Release 上已有同一份 office-kit:从 assets/ 删掉,名单与说明写进 GITHUB_ENV(带下载链接)', async () => {
    const file = envFile()
    const io = memIo(localSizes())
    const { fetchImpl } = fakeApis([GITEE_LIST, { ...GITEE_OTHER_FILES, body: [{ name: KIT.name, size: KIT.size }] }, GITEE_FILES])
    const result = await runGiteeSyncAssets({
      env: { ...ENV_FOR_ASSETS, GITHUB_ENV: file },
      io,
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result.removed).toEqual([KIT.name])
    expect([...io.store.keys()].sort()).toEqual(SMALL_NAMES)
    const written = readFileSync(file, 'utf8')
    expect(written).toContain(`SKIPPED_ASSETS=${KIT.name}`)
    expect(written).toContain(`MIRROR_SKIPPED_DUPLICATE=${KIT.name}`)
    expect(written).toContain('MIRROR_SKIPPED_QUOTA=')
    expect(written).toContain('与 v9.9.8 上的是同一份文件')
    expect(written).toContain(`https://gitee.com/go/gr/releases/download/v9.9.8/${KIT.name}`)
    // 多行值用分隔符包起来(GITHUB_ENV 的写法)
    expect(written).toMatch(/SKIPPED_NOTE<<EA_SKIPPED_NOTE\n[\s\S]*\nEA_SKIPPED_NOTE\n/)
    expect(written).not.toContain('gitee-secret')
  })

  it('配额放不下:删掉并写「配额已满」', async () => {
    const file = envFile()
    const io = memIo(localSizes())
    const { fetchImpl } = fakeApis([GITEE_LIST, { ...GITEE_OTHER_FILES, body: [{ name: 'old.zip', size: 1_008_158_060 }] }, GITEE_FILES])
    await runGiteeSyncAssets({ env: { ...ENV_FOR_ASSETS, GITHUB_ENV: file }, io, fetchImpl, apiRoots: API_ROOTS })
    expect(io.store.has(KIT.name)).toBe(false)
    const written = readFileSync(file, 'utf8')
    expect(written).toContain(`MIRROR_SKIPPED_QUOTA=${KIT.name}`)
    expect(written).toContain('Gitee 仓库附件配额')
  })

  it('batch261:上一版有同名同大小的更新清单与校验和:这些照常留下(只有 office-kit 当重复删掉)', async () => {
    const file = envFile()
    const io = memIo(localSizes())
    const sizeOf = (name: string) => RELEASED_ASSETS.find((a) => a.name === name)!.size
    const { fetchImpl } = fakeApis([
      GITEE_LIST,
      { ...GITEE_OTHER_FILES, body: MIRRORED.map((name) => ({ name, size: sizeOf(name) })) },
      GITEE_FILES,
    ])
    const result = await runGiteeSyncAssets({ env: { ...ENV_FOR_ASSETS, GITHUB_ENV: file }, io, fetchImpl, apiRoots: API_ROOTS })
    expect(result.removed).toEqual([KIT.name])
    const written = readFileSync(file, 'utf8')
    expect(written).toContain(`MIRROR_EXPECTED=${SMALL_NAMES.join(' ')}`)
    expect(written).toContain(`MIRROR_SKIPPED_DUPLICATE=${KIT.name}\n`)
  })

  it('下载步骤预检删掉的超限文件:并进同一份 SKIPPED_ASSETS 与说明', async () => {
    const file = envFile()
    const { fetchImpl } = fakeApis([GITEE_LIST, GITEE_OTHER_FILES, GITEE_FILES])
    await runGiteeSyncAssets({
      env: { ...ENV_FOR_ASSETS, GITHUB_ENV: file, SKIPPED_ASSETS: ' Education-Advisor-Setup.exe Education-Advisor-x64.dmg ' },
      io: memIo(localSizes()),
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    const written = readFileSync(file, 'utf8')
    expect(written).toContain('SKIPPED_ASSETS=Education-Advisor-Setup.exe Education-Advisor-x64.dmg')
    expect(written).toContain('超出 Gitee 单附件上限（100MB）：Education-Advisor-Setup.exe、Education-Advisor-x64.dmg')
  })

  it('都能进:什么都不删,GITHUB_ENV 里名单为空', async () => {
    const file = envFile()
    const io = memIo(localSizes())
    const { fetchImpl } = fakeApis([GITEE_LIST, GITEE_OTHER_FILES, GITEE_FILES])
    const result = await runGiteeSyncAssets({ env: { ...ENV_FOR_ASSETS, GITHUB_ENV: file }, io, fetchImpl, apiRoots: API_ROOTS })
    expect(result.removed).toEqual([])
    expect(io.store.size).toBe(MIRRORED.length)
    const written = readFileSync(file, 'utf8')
    expect(written).toContain('SKIPPED_ASSETS=\n')
  })

  it('读不到 Gitee 的现状:抛错让这一步失败,文件不动(镜像还没动,停下来是安全的)', async () => {
    const file = envFile()
    const io = memIo(localSizes())
    const { fetchImpl } = fakeApis([{ ...GITEE_LIST, status: 502, body: {} }])
    const failure = runGiteeSyncAssets({ env: { ...ENV_FOR_ASSETS, GITHUB_ENV: file }, io, fetchImpl, apiRoots: API_ROOTS })
    await expect(failure).rejects.toThrow(/502/)
    await expect(failure).rejects.not.toThrow(/gitee-secret/)
    expect(io.store.size).toBe(MIRRORED.length)
    expect(readFileSync(file, 'utf8')).toBe('')
  })

  it('接线不全(缺环境变量):直接抛错点名', async () => {
    const { GITEE_TOKEN: _dropped, ...withoutToken } = ENV_FOR_ASSETS
    const failure = runGiteeSyncAssets({
      env: withoutToken,
      io: memIo({}),
      fetchImpl: fakeApis([]).fetchImpl,
      apiRoots: API_ROOTS,
    })
    await expect(failure).rejects.toThrow(/GITEE_TOKEN/)
    await expect(failure).rejects.toThrow(/GITHUB_ENV/)
  })
})

describe('buildSkippedNote — 写进 Release 描述的说明', () => {
  it('三类各一句;没有的不写', () => {
    expect(
      buildSkippedNote(
        {
          tooLarge: ['a.exe'],
          duplicate: [{ name: 'k.zip', holder: 'v1' }],
          quota: ['b.deb'],
        },
        { giteeOwner: 'go', giteeRepo: 'gr' },
      ),
    ).toBe(
      [
        '- 超出 Gitee 单附件上限（100MB）：a.exe',
        '- 与 v1 上的是同一份文件，不重复上传：k.zip（下载：https://gitee.com/go/gr/releases/download/v1/k.zip）',
        '- Gitee 仓库附件配额（1GB）已满，放不下：b.deb',
      ].join('\n'),
    )
    expect(buildSkippedNote({}, { giteeOwner: 'go', giteeRepo: 'gr' })).toBe('')
    // 工作流把它放进未加引号的 heredoc:反引号是命令替换、$ 是变量展开,说明里都不能出现
    const note = buildSkippedNote(
      { tooLarge: ['a.exe'], duplicate: [{ name: 'k.zip', holder: 'v1' }], quota: ['b.deb'] },
      { giteeOwner: 'go', giteeRepo: 'gr' },
    )
    expect(note).not.toMatch(/[`$]/)
  })
})

// =============================================================
// batch 259 — 少扫 Gitee:判定与筛附件共用一份现状;核对照筛附件留下的名单
//
// 缺陷形态:认清「重复 / 配额」要把 Gitee 上每个 Release 的附件都列一遍(每个 Release 一次请求),
// 判定、筛附件、核对三步各扫一遍就是七十来次;Gitee 不公布限流口径,本机匿名请求几十次就被 403。
// 契约:
//   - 判定那一步把镜像现状写进 GITEE_SYNC_CACHE(一个文件);筛附件那一步有缓存就用、没有再自己扫;
//     缓存的 tag 对不上、读不到、解析不了都当作没有;
//   - 筛附件那一步把「留下要传的名单」写成 MIRROR_EXPECTED;核对照名单查,只读本 Release 的附件
//     (两次请求,不再扫全部 Release),这时不需要 GitHub 的凭证;
//   - 被 403 / 429 拒了退避重试。
// =============================================================

describe('Gitee 接口的节奏', () => {
  it('403 / 429 退避重试,重试后 2xx 照常返回', async () => {
    const statuses = [403, 429, 200]
    let calls = 0
    const fetchImpl = (async () => {
      const status = statuses[calls]
      calls++
      return new Response(JSON.stringify(status === 200 ? { ok: true } : {}), { status })
    }) as unknown as typeof fetch
    const json = await fetchJson('https://gitee.test/api/v5/repos/go/gr/releases?access_token=gitee-secret', {
      fetchImpl,
      pacing: { betweenCallsMs: 0, retryDelaysMs: [0, 0] },
    })
    expect(json).toEqual({ ok: true })
    expect(calls).toBe(3)
  })

  it('重试用完还是 403:抛错带状态码,不带查询串里的凭证', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch
    const failure = fetchJson('https://gitee.test/api/v5/repos/go/gr/releases?access_token=gitee-secret', {
      fetchImpl,
      pacing: { betweenCallsMs: 0, retryDelaysMs: [0] },
    })
    await expect(failure).rejects.toThrow(/releases 返回 HTTP 403/)
    await expect(failure).rejects.not.toThrow(/gitee-secret/)
  })

  it('404 不重试(直接当作没有)', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch
    const json = await fetchJson('https://gitee.test/x', { fetchImpl, pacing: { betweenCallsMs: 0, retryDelaysMs: [0] } })
    expect(json).toBeNull()
    expect(calls).toBe(1)
  })
})

describe('判定与筛附件共用一份镜像现状', () => {
  /** 一个新建的空文件(目录用例结束由助手删) */
  const newFile = (prefix: string, name: string) => {
    const file = join(tempDir(prefix), name)
    writeFileSync(file, '')
    return file
  }
  const PLAN_ENV = {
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
  const ioWithRealReads = () => ({ ...memIo(localSizes()), readFile: async (file: string) => readFileSync(file, 'utf8') })

  it('判定那一步把现状写进 GITEE_SYNC_CACHE', async () => {
    const cache = newFile('ea-gitee-sync-cache-', 'mirror.json')
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, ...GITEE_ROUTES])
    await runGiteeSyncPlan({
      env: { ...PLAN_ENV, GITHUB_ENV: newFile('ea-gitee-sync-cache-', 'env'), GITEE_SYNC_CACHE: cache },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual({
      tag: 'v9.9.9',
      giteeReleases: [OTHER_MIRROR],
      ownAttachmentNames: MIRRORED,
    })
  })

  it('缓存写不进去(路径不存在)不算错:判定照常出', async () => {
    const { fetchImpl } = fakeApis([REF, PEELED, RELEASE, ...GITEE_ROUTES])
    const result = await runGiteeSyncPlan({
      env: { ...PLAN_ENV, GITHUB_ENV: newFile('ea-gitee-sync-cache-', 'env'), GITEE_SYNC_CACHE: join(tempDir('ea-gitee-sync-x-'), 'no', 'such', 'dir', 'mirror.json') },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result.plan?.skip).toBe(true)
  })

  it('筛附件那一步有缓存就不再扫 Gitee(接口一个请求都不发)', async () => {
    const cache = newFile('ea-gitee-sync-cache-', 'mirror.json')
    writeFileSync(cache, JSON.stringify({ tag: 'v9.9.9', giteeReleases: [MIRROR_OF('v9.9.8', [{ name: KIT.name, size: KIT.size }])] }))
    const envOut = newFile('ea-gitee-sync-cache-', 'env')
    const { fetchImpl } = fakeApis([])
    const result = await runGiteeSyncAssets({
      env: { ...ENV_FOR_ASSETS, GITHUB_ENV: envOut, GITEE_SYNC_CACHE: cache },
      io: ioWithRealReads(),
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result.removed).toEqual([KIT.name])
    expect(readFileSync(envOut, 'utf8')).toContain(`MIRROR_EXPECTED=${SMALL_NAMES.join(' ')}`)
  })

  it('筛附件那一步把「同步前本 Release 已有的附件」写成 MIRROR_BEFORE(来自缓存)', async () => {
    const cache = newFile('ea-gitee-sync-cache-', 'mirror.json')
    writeFileSync(
      cache,
      JSON.stringify({ tag: 'v9.9.9', giteeReleases: [], ownAttachmentNames: SMALL_NAMES }),
    )
    const envOut = newFile('ea-gitee-sync-cache-', 'env')
    await runGiteeSyncAssets({
      env: { ...ENV_FOR_ASSETS, GITHUB_ENV: envOut, GITEE_SYNC_CACHE: cache },
      io: ioWithRealReads(),
      fetchImpl: fakeApis([]).fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(readFileSync(envOut, 'utf8')).toContain(`MIRROR_BEFORE=${SMALL_NAMES.join(' ')}\n`)
  })

  it('缓存的 tag 对不上 / 读不到 / 解析不了:当作没有,自己扫', async () => {
    const cases: string[] = [
      JSON.stringify({ tag: 'v9.8.8', giteeReleases: [] }),
      '{not json',
      JSON.stringify({ tag: 'v9.9.9', giteeReleases: 'nope' }),
    ]
    for (const cached of cases) {
      const cache = newFile('ea-gitee-sync-cache-', 'mirror.json')
      writeFileSync(cache, cached)
      const { calls, fetchImpl } = fakeApis([GITEE_LIST, { ...GITEE_OTHER_FILES, body: [{ name: KIT.name, size: KIT.size }] }, GITEE_FILES])
      await runGiteeSyncAssets({
        env: { ...ENV_FOR_ASSETS, GITHUB_ENV: newFile('ea-gitee-sync-cache-', 'env'), GITEE_SYNC_CACHE: cache },
        io: ioWithRealReads(),
        fetchImpl,
        apiRoots: API_ROOTS,
      })
      expect(calls.some((call) => call.pathname === GITEE_OTHER_FILES.path)).toBe(true)
    }
  })

  it('没有缓存文件(判定那一步取不到数时):当作没有,自己扫', async () => {
    const { calls, fetchImpl } = fakeApis([GITEE_LIST, GITEE_OTHER_FILES, GITEE_FILES])
    await runGiteeSyncAssets({
      env: { ...ENV_FOR_ASSETS, GITHUB_ENV: newFile('ea-gitee-sync-cache-', 'env'), GITEE_SYNC_CACHE: join(tempDir('ea-gitee-sync-x-'), 'missing.json') },
      io: ioWithRealReads(),
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(calls.some((call) => call.pathname === GITEE_LIST.path)).toBe(true)
  })
})

describe('runGiteeSyncVerify — 照筛附件留下的名单查', () => {
  it('有 MIRROR_EXPECTED:只问 Release 列表与本 Release 的附件,不扫其余 Release,也不要 GitHub 的凭证', async () => {
    const { calls, fetchImpl } = fakeApis([
      GITEE_LIST,
      { ...GITEE_FILES, body: MIRRORED.slice(0, 4).map((name) => ({ name })) },
    ])
    const result = await runGiteeSyncVerify({
      env: { TAG: 'v9.9.9', GITEE_OWNER: 'go', GITEE_REPO: 'gr', GITEE_TOKEN: 'gitee-secret', MIRROR_EXPECTED: MIRRORED.join(' ') },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result.ok).toBe(false)
    expect(result.missing).toEqual([KIT.name])
    expect(calls.map((call) => call.pathname)).toEqual([GITEE_LIST.path, GITEE_FILES.path])
  })

  it('名单上的都在:ok', async () => {
    const { fetchImpl } = fakeApis([GITEE_LIST, GITEE_FILES])
    const result = await runGiteeSyncVerify({
      env: { TAG: 'v9.9.9', GITEE_OWNER: 'go', GITEE_REPO: 'gr', GITEE_TOKEN: 'gitee-secret', MIRROR_EXPECTED: MIRRORED.join(' ') },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result).toEqual({ ok: true, missing: [], skipped: null, warning: null })
  })

  it('照名单查时读不到本 Release 的附件:不下「齐全」的结论', async () => {
    const { fetchImpl } = fakeApis([{ ...GITEE_LIST, status: 502, body: {} }])
    const result = await runGiteeSyncVerify({
      env: { TAG: 'v9.9.9', GITEE_OWNER: 'go', GITEE_REPO: 'gr', GITEE_TOKEN: 'gitee-secret', MIRROR_EXPECTED: MIRRORED.join(' ') },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result.ok).toBe(false)
    expect(result.warning).toMatch(/502/)
  })

  // batch261 的实战形状:计划把 4 个小文件当重复删了(MIRROR_EXPECTED 为空),
  // 核对若只看计划就判了齐全 —— 与计划无关的保险必须红
  it('与计划无关的保险:同步前有的小文件同步后没了 → 不 ok,哪怕计划说一个都不用传', async () => {
    const { fetchImpl } = fakeApis([GITEE_LIST, { ...GITEE_FILES, body: [] }])
    const result = await runGiteeSyncVerify({
      env: {
        TAG: 'v9.9.9',
        GITEE_OWNER: 'go',
        GITEE_REPO: 'gr',
        GITEE_TOKEN: 'gitee-secret',
        MIRROR_EXPECTED: '',
        MIRROR_BEFORE: SMALL_NAMES.join(' '),
      },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result.ok).toBe(false)
    expect(result.missing).toEqual(SMALL_NAMES)
  })

  it('保险只管文件名不带版本号的:同步前的 office-kit 作为重复被去掉,不算缺口', async () => {
    const { fetchImpl } = fakeApis([GITEE_LIST, GITEE_FILES])
    const result = await runGiteeSyncVerify({
      env: {
        TAG: 'v9.9.9',
        GITEE_OWNER: 'go',
        GITEE_REPO: 'gr',
        GITEE_TOKEN: 'gitee-secret',
        MIRROR_EXPECTED: SMALL_NAMES.join(' '),
        MIRROR_BEFORE: MIRRORED.join(' '),
      },
      fetchImpl,
      apiRoots: API_ROOTS,
    })
    expect(result).toEqual({ ok: true, missing: [], skipped: null, warning: null })
  })
})
