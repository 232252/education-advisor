// scripts/lib/gitee-mirror-sync.mjs 的类型声明。
// 这个库被 tests/main/gitee-mirror-sync.test.ts import(tsc 不检查 tests/,这里是为了编辑器与以后的 src 用例)。
// 库里新增导出而这里没跟上时,用到的对方会报「没有这个导出」—— 以库为准,在这里补上。

export type MirrorAsset = {
  name: string
  size: number
}

/** 哪些附件进 Gitee 镜像。 */
export const MIRROR_RULE: {
  readonly skipGlobs: readonly string[]
  readonly maxAttachmentBytes: number
}

/** 该出现在 Gitee 镜像里的附件名(按名字排序,与 GitHub 上的排列无关)。 */
export function mirroredAssetNames(assets: readonly MirrorAsset[]): string[]

export type GiteeSyncPlanInput = {
  /** gitee-sync 自己的触发方式(workflow_run / workflow_dispatch) */
  triggerEvent: string
  /** Release 工作流的触发方式(push / workflow_dispatch) */
  upstreamEvent: string
  /** Release 工作流这一轮跑的提交 */
  headSha: string
  tag: {
    /** tag 的 ref 对象(带注释的 tag 是 tag 对象,轻量 tag 就是提交) */
    objectSha: string
    /** tag 指向的提交 */
    commitSha: string
  }
  githubAssets: readonly MirrorAsset[]
  giteeAttachmentNames: readonly string[]
}

export type GiteeSyncPlan = {
  /** true = 跳过下载、重建与上传 */
  skip: boolean
  /** 该在镜像里、却不在的附件 */
  missing: string[]
  /** 给人看的一句话 */
  reason: string
}

/** 这一轮要不要重建镜像。纯函数。 */
export function planGiteeSync(input: GiteeSyncPlanInput): GiteeSyncPlan

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** GET 一个 JSON 接口;404 返回 null,其它非 2xx 抛错(报错只带路径,不带查询串)。 */
export function fetchJson(
  url: string,
  options?: { token?: string; fetchImpl?: FetchLike; timeoutMs?: number },
): Promise<unknown>

/** 取判定要用的数:tag 指向的提交、GitHub 上的附件、Gitee 上已有的附件。两边都只读。 */
export function loadGiteeSyncInputs(options: {
  repo: string
  tag: string
  ghToken?: string
  giteeOwner: string
  giteeRepo: string
  giteeToken?: string
  fetchImpl?: FetchLike
  apiRoots?: { github: string; gitee: string }
}): Promise<Pick<GiteeSyncPlanInput, 'tag' | 'githubAssets' | 'giteeAttachmentNames'>>

export type GiteeSyncPlanRun =
  | { plan: GiteeSyncPlan; skipWritten: boolean; warning: null }
  /** 接口取不到数:不下「跳过」的结论(照常同步) */
  | { plan: null; skipWritten: false; warning: string }

/**
 * 工作流那一步:取数 → 判定 → 要跳过时往 env.GITHUB_ENV 追加 SKIP_SYNC=1。
 * 接口取不到数:带一条告警返回;接线不全(缺环境变量):抛错点名。
 */
export function runGiteeSyncPlan(options: {
  env: NodeJS.ProcessEnv
  fetchImpl?: FetchLike
  apiRoots?: { github: string; gitee: string }
  appendEnv?: (file: string, text: string) => unknown
}): Promise<GiteeSyncPlanRun>
