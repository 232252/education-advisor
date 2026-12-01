// =============================================================
// dsh 运行时生命周期客户端
//
// chatStream 产出 AsyncGenerator<StreamEvent>，IPC 与渲染端只认这一份事件。
//
// 只依赖本仓库自定义的 DshClientLike：@deepseek-ai/dsh-sdk-client 是
// pre-stable 且 ESM-only，编译期不引用它，由 loadSdkClient() 运行时装载，
// 测试注入假客户端即可。
// =============================================================

import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AgentQuestionItem } from '@shared/api/agent-question'
import type { StreamEvent, TokenUsage } from '@shared/types/ai'
import {
  createBackoffState,
  DEFAULT_RECONNECT_DELAYS_MS,
  nextBackoffDelay,
  resetBackoff,
} from '../channels/adapters/_shared/reconnect'
import { requestAgentQuestion } from './agent-question'
import { dshRuntimeBin, dshSdkEntry, waitForDshRuntime } from './bundled-archive'
import { configureDshCatalogRoot } from './dsh-model-catalog'
import { configureDshModelSettings, syncDshCredentialRoutes } from './dsh-model-settings'
import { EAA_MCP_TOKEN_ENV, EAA_MCP_URL_ENV } from './eaa-tools-contract'
import { ensureEaaHardeningPatch } from './hardening'
import { setEaaToolsPluginTarget } from './plugin-install'
import { type DshRouteModelSource, dshRouteModelEntry } from './profile-overrides'
import {
  dshProviderRouting,
  dshSubprocessEnv,
  probeCredentialPlan,
  providersToDeclare,
  writeProviderPatchFile,
} from './provider-patch'
import {
  mergeProbeLlmConfig,
  profileRouteFill,
  readLlmProviders,
  readLlmRowConfig,
  syncUncataloguedRouteModels,
  withProfileCredentialRefs,
} from './provider-profile-patch'
import { mapDshSessionEvent } from './stream-mapper'
import type { DshSessionEvent, DshSessionEventNotification } from './wire-types'

/** dsh `session/prompt` 的 content block（文本路由只需 text） */
export interface DshPromptTextBlock {
  type: 'text'
  text: string
}

/**
 * dsh 只接受这四种栅格 mime（SdkEncodedImageBlock），且会在受理时校验；
 * 因此映射 pi 的 ImageContent(mimeType: string) 时必须显式收窄。
 */
export type DshImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface DshPromptImageBlock {
  type: 'image'
  /** 规范 base64 */
  data: string
  mimeType: DshImageMimeType
}

export type DshPromptBlock = DshPromptTextBlock | DshPromptImageBlock

export interface DshNotification {
  method: string
  params: Record<string, unknown>
}

/**
 * dsh NotificationSubscription 的公开面。
 * close() 会丢弃排队项并让挂起的 next() reject —— prompt 失败正靠它解阻塞。
 */
export interface DshSubscriptionLike {
  next(): Promise<DshNotification>
  close(): void
}

const DSH_SUPERVISOR_STABLE_RESET_MS = 60_000

export interface DshProcessExit {
  code: number | null
  signal: NodeJS.Signals | null
  error?: string
}

export type DshSupervisorPhase = 'idle' | 'starting' | 'ready' | 'backoff' | 'failed' | 'disposed'

export interface DshSupervisorState {
  phase: DshSupervisorPhase
  /** 每次创建 client 自增；旧代的完成/退出结果不得改写新代状态。 */
  generation: number
  /** 当前连续崩溃后的重建次数。 */
  attempt: number
  nextRetryAt?: number
  lastError?: string
}

export type DshSupervisorEvent =
  | { type: 'starting' | 'ready' | 'disposed'; generation: number }
  | {
      type: 'exit'
      generation: number
      error: string
      code: number | null
      signal: NodeJS.Signals | null
    }
  | { type: 'backoff'; generation: number; attempt: number; delayMs: number }
  | { type: 'exhausted'; generation: number; attempt: number; error: string }

/** @deepseek-ai/dsh-sdk-client 的 HarnessClient 中被本模块使用的子集 */
export interface DshClientLike {
  initialize(params: {
    cwd: string
    provider: string
    model: string
    maxTokens?: number
    reasoningEffort?: string
  }): Promise<unknown>
  prompt(sessionId: string, blocks: readonly DshPromptBlock[]): Promise<unknown>
  /**
   * 恢复持久化会话（SDK 公开方法）。失败按「没有可恢复的历史」处理，
   * 调用方回退文本前缀；可选以兼容不带该方法的测试替身。
   */
  resumeSession?(sessionId: string): Promise<void>
  /** 设置会话有效工作目录（SDK 公开方法）；可选以兼容测试替身 */
  setWorkingDirectory?(sessionId: string, path: string): Promise<string>
  /**
   * 通用 JSON-RPC 请求（SDK 公开方法）。斜杠指令经 session/query 路由，
   * 而 queryInput 不在包导出里，故用 request 直发。可选以兼容测试替身。
   */
  request?(method: string, params?: object): Promise<unknown>
  /** filter 是纯谓词，不是数据回调；事件只从 subscription 取 */
  subscribe(filter: (n: DshNotification) => boolean): DshSubscriptionLike
  close(): Promise<void>
  /**
   * 可测的进程退出接缝。真实 SDK 暂未公开该钩子，由 runtime 监听其 child；
   * 假客户端可实现它，避免单测依赖真实子进程。
   */
  onProcessExit?(listener: (exit: DshProcessExit) => void): () => void
}

export interface DshChatStreamParams {
  providerId: string
  modelId: string
  messages: Array<{ role: string; content: string }>
  /**
   * 直接给定 prompt content blocks（文本/图片混排）。
   * 给了就不再从 messages 取文本 —— 试卷识别的图像输入必须走这条，
   * 否则 lastUserText 会把图片静默丢掉。
   */
  blocks?: DshPromptBlock[]
  /**
   * dsh 由 dsh-system-prompt 插件把系统提示渲染成 surface node 0，
   * SDK 的 session/prompt 没有 system 角色入参；因此这里显式带过来时
   * 作为首个 text block 前置进 prompt，行为可在 session log 里复核。
   */
  systemPrompt?: string
  maxTokens?: number
  /**
   * 本轮不生效：SDK 无按请求覆盖推理档位的入口，reasoningEffort 只在 initialize
   * 定死。上层（pi-ai-service）把它带进子进程构造，换档位即换子进程。
   */
  thinking?: string
  /**
   * 原生多轮会话键（如 agent id）。给了就用稳定 sessionId：同进程多轮复用、
   * 新进程首轮 resumeSession 恢复 dsh 持久化历史，不再拼文本前缀。
   * 省略则维持老行为（每轮新 session + 文本前缀），直连纯解析链路不受影响。
   */
  sessionKey?: string
  /** 会话有效工作目录（绝对路径）；给了就在首轮 prompt 前绑给 dsh */
  workingDirectory?: string
  /**
   * 斜杠指令输入：走 DSH 原生 session/query（prompt-or-command 路由）而非
   * session/prompt。纯状态指令靠 session.query.completed 收尾，不依赖 turn/end。
   * 省略则维持普通对话路径，行为逐字不变。
   */
  command?: boolean
}

/**
 * 装载 dsh SDK。
 *
 * `new Function` 是必需的：主进程构建成 CJS，打包器会把字面量 `import()`
 * 降级成 `require()`，而该包只有 ESM 出口（"type":"module"）。函数体对打包器
 * 不可见，运行时仍是真正的动态 import；也避免未安装依赖时构建期解析失败。
 */
export async function loadSdkClient(): Promise<new (options: unknown) => DshClientLike> {
  await waitForDshRuntime()
  const { installDshNodeSpawnHook } = await import('./dsh-node')
  installDshNodeSpawnHook()
  const dynamicImport = new Function('specifier', 'return import(specifier)') as (
    s: string,
  ) => Promise<{ HarnessClient: new (options: unknown) => DshClientLike }>
  // Packaged builds import the extracted tree so peer packages (dsh-scope, …)
  // resolve next to the client. Dev keeps the bare specifier.
  const specifier = runtimeSdkEntry
    ? pathToFileURL(runtimeSdkEntry).href
    : '@deepseek-ai/dsh-sdk-client'
  const mod = await dynamicImport(specifier)
  return mod.HarnessClient
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * SDK 0.2.2-rc.5 未公开 process-exit 事件，但 HarnessClient.start() 会把
 * spawn 结果放在 child 字段。这里只读该接缝；未来 SDK 提供公开钩子后优先用钩子。
 */
function watchClientProcess(
  client: DshClientLike,
  listener: (exit: DshProcessExit) => void,
): () => void {
  if (client.onProcessExit) return client.onProcessExit(listener)
  const child = (client as unknown as { child?: ChildProcess }).child
  if (!child || typeof child.once !== 'function') return () => undefined
  let notified = false
  const notify = (exit: DshProcessExit) => {
    if (notified) return
    notified = true
    listener(exit)
  }
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => notify({ code, signal })
  const onError = (error: Error) => notify({ code: null, signal: null, error: error.message })
  child.once('exit', onExit)
  child.once('error', onError)
  return () => {
    child.removeListener('exit', onExit)
    child.removeListener('error', onError)
  }
}

function dshProcessExitError(exit: DshProcessExit): Error {
  const detail = exit.error
    ? `error=${exit.error}`
    : `code=${exit.code ?? 'null'}${exit.signal ? ` signal=${exit.signal}` : ''}`
  return new Error(
    `dsh SDK 子进程已退出（${detail}），当前运行已中止；不会自动重放已提交操作，请确认状态后重试`,
  )
}

/**
 * dsh 子进程的工作目录（session log 落点）。
 * 由 bootstrap 注入 app.getPath('userData')：services 层不直接依赖 electron，
 * 现有单测在无 electron 环境的 node 项目里跑 piAIService，import 它会炸。
 */
let runtimeCwd = process.cwd()

/**
 * dsh 可执行入口（`@deepseek-ai/dsh` 的 bin），由 bootstrap 注入。
 * 不注入时 SDK 自己 resolve —— 主进程在 app.asar 里时它 resolve 到的是 asar 内路径，
 * 纯 node 子进程读不到（见 toUnpackedAsarPath），所以打包态必须注入。
 */
let runtimeDshBin: string | undefined
/** Absolute path of the extracted SDK entry. Unset in dev (bare import). */
let runtimeSdkEntry: string | undefined
let lastRuntimeOpts: Parameters<typeof configureDshRuntime>[0] | null = null

/**
 * 「路由名 + 模型 id → app 目录里的那个模型」，由 bootstrap 注入（pi-ai 的
 * resolveModel）。patch 需要它来给钉住的那条路由补 models 条目：实测 dsh 的
 * llm-pi-ai 路由不沿用 pi 现成目录，缺条目就是 has no configured model。
 */
type DshRouteModelLookup = (route: string, modelId: string) => DshRouteModelSource | undefined
let runtimeRouteModel: DshRouteModelLookup | undefined
/** sdk profile 的 DSH_HOME。空字符串表示沿用 dsh 自己的默认目录。 */
let runtimeSdkHome = ''
/**
 * 按需组件（office 转 PDF 的 libreoffice-kit）解压根，注入成子进程的
 * NODE_PATH。空字符串表示没有（组件未装/开发态在 bundled 树里）。
 */
let runtimeExtraModulesDir = ''

/** 教师目录里这个路由和模型的说明。没注入时返回 undefined。 */
export function describeConfiguredRouteModel(
  route: string,
  modelId: string,
): DshRouteModelSource | undefined {
  return runtimeRouteModel?.(route, modelId)
}

export function configureDshRuntime(opts: {
  cwd: string
  dshBin?: string
  routeModel?: DshRouteModelLookup
  /** 教师对话的 profile 目录。和连接中心的 web home 分开。 */
  sdkHome?: string
  /** vendor/eaa-tools 的绝对路径。和 sdkHome 一起给出才会安装插件。 */
  toolsDir?: string
  /** 按需组件目录（office-kit-service 的 extraModulesDir），进 NODE_PATH。 */
  extraModulesDir?: string
  /** 解压后的 dsh-sdk-client 入口。打包态由 runtime zip 提供。 */
  sdkClientEntry?: string
  /**
   * 官方 pi-ai 目录所在的运行时根（含 node_modules/@earendil-works/pi-ai）。
   * 打包态是解压后的 dsh-bundles/dsh-runtime，不是 userData 本身。
   * 省略时退回 cwd，仅给单测/未解压前的早期调用。
   */
  catalogRoot?: string
}): void {
  lastRuntimeOpts = opts
  runtimeCwd = opts.cwd
  // 无条件覆盖：整次装配只有一个调用方，缺省即「没有可用入口」，不能沿用上一次的值
  runtimeDshBin = opts.dshBin
  runtimeSdkEntry = opts.sdkClientEntry
  runtimeRouteModel = opts.routeModel
  runtimeSdkHome = opts.sdkHome ?? ''
  runtimeExtraModulesDir = opts.extraModulesDir ?? ''
  configureDshCatalogRoot(opts.catalogRoot ?? opts.cwd)
  configureDshModelSettings(opts.sdkHome ? join(opts.sdkHome, 'profiles', 'sdk') : '')
  setEaaToolsPluginTarget(
    opts.sdkHome && opts.toolsDir && opts.dshBin
      ? { home: opts.sdkHome, toolsDir: opts.toolsDir, dshBin: opts.dshBin }
      : null,
  )
}
export function getConfiguredDshBin(): string | undefined {
  return runtimeDshBin
}

/** sdk profile 的 DSH_HOME。未配置时为空字符串。 */
export function getDshSdkHome(): string {
  return runtimeSdkHome
}

export function getDshRuntimeCwd(): string {
  return runtimeCwd
}

/** Point the child and the SDK import at a zip extracted under userData. */
export function retargetPackagedDsh(root: string): void {
  if (!lastRuntimeOpts) return
  const bin = dshRuntimeBin(root)
  const sdk = dshSdkEntry(root)
  configureDshRuntime({
    ...lastRuntimeOpts,
    dshBin: bin,
    sdkClientEntry: sdk,
    // Official catalog lives next to the extracted runtime, not under userData.
    catalogRoot: root,
  })
}

/**
 * `app.asar` → `app.asar.unpacked`：electron-builder 的 asarUnpack 把匹配文件解到
 * 归档**外面**的同名目录，而 Electron 的模块解析器仍返回归档内路径。
 * 主进程自己读无所谓（fs 补丁透明），但 SDK 用 process.execPath 另起的是纯 node
 * 子进程，归档对它不可见 —— 交给它的每个路径都得是真实磁盘路径。
 */
export function toUnpackedAsarPath(p: string): string {
  return p.split(`${sep}app.asar${sep}`).join(`${sep}app.asar.unpacked${sep}`)
}

/**
 * 算出「node 子进程能真的打开」的 dsh 入口路径。anchor 由 bootstrap 给
 * （app.getAppPath()：dev 是仓库根，打包态是 resources/app.asar）。
 *
 * 解析不到就返回 undefined 而不是抛错：那属于装配问题，交给第一次 AI 调用带
 * 着 dsh 的原始错误报出来，比启动期把 app 卡死好。
 */
export function resolveDshEntryPath(anchorDir: string): string | undefined {
  try {
    const req = createRequire(join(anchorDir, 'package.json'))
    const manifestPath = req.resolve('@deepseek-ai/dsh/package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      bin?: string | Record<string, string>
    }
    const bin = typeof manifest.bin === 'object' ? manifest.bin?.dsh : manifest.bin
    if (typeof bin !== 'string' || !bin) return undefined
    const entry = toUnpackedAsarPath(join(dirname(manifestPath), bin))
    return existsSync(entry) ? entry : undefined
  } catch {
    return undefined
  }
}

/** 主进程跑在 Electron 里（dev 与打包态都是）＝ process.execPath 是 Electron 二进制 */
export function isElectronMainProcess(): boolean {
  return Boolean(process.versions.electron)
}

/**
 * 子进程 initialize 定死的那组路由值 → 唯一标识。换其中任何一个都得换子进程。
 * 上层缓存 dsh 运行时时必须用同一个函数算键，否则缓存与 routeKey 会各说各话。
 */
export function dshPinnedKey(opts: {
  provider: string
  model: string
  maxTokens?: number
  reasoningEffort?: string
  configFingerprint?: string
}): string {
  return [
    opts.provider,
    opts.model,
    opts.maxTokens ?? '',
    opts.reasoningEffort ?? '',
    opts.configFingerprint ?? '',
  ].join('\u0000')
}

function sessionIdOf(n: DshNotification): string | undefined {
  return (n.params as Partial<DshSessionEventNotification> | undefined)?.sessionId
}

/**
 * SDK 子进程的启动参数。
 * 单独抽出以便在 vitest 里断言（真实构造路径要 import ESM，见 sdk-integration
 * 测试里对 SSR dynamic import 限制的说明）。
 *
 * patches 为空时整个键省略：dsh 侧按「内部 patch 在下、调用方 patch 在上」的顺序应用。
 *
 * Electron 专属项：
 * - dshBin：归档内路径对纯 node 子进程不可见，必须换成 app.asar.unpacked 的真实路径。
 * - ELECTRON_RUN_AS_NODE：SDK 写死用 process.execPath。dsh 0.2.2-rc.1 起拒绝
 *   Electron 45 的指纹，所以真正拉起前会改走独立 node，并去掉这个变量。
 *   只有找不到 node 时才仍用 Electron 自己的 exe，这时必须带上它，否则起的是
 *   第二个应用窗口。
 */
export function dshLaunchOptions(opts: {
  cwd: string
  patches?: string[]
  env?: Record<string, string>
  /** 运行时向教师提问的回调（SDK onUserQuestion）；省略则不声明提问能力 */
  onUserQuestion?: (
    request: { requestId: string; sessionId: string; questions: unknown[] },
    context: { signal: AbortSignal },
  ) => Promise<unknown>
}): Record<string, unknown> {
  const patches = opts.patches?.filter(Boolean) ?? []
  const base: Record<string, unknown> = patches.length
    ? { processCwd: opts.cwd, patches }
    : { processCwd: opts.cwd }
  if (runtimeSdkHome) base.dshHome = runtimeSdkHome
  // SDK 的 env 是整体替换语义，所以要么原样省略（沿用继承），要么带全量环境
  if (isElectronMainProcess()) {
    base.env = {
      ...(opts.env ?? (process.env as Record<string, string>)),
      ELECTRON_RUN_AS_NODE: '1',
    }
    applyExtraModulesPath(base.env as Record<string, string>)
  } else if (opts.env) {
    base.env = opts.env
    applyExtraModulesPath(base.env as Record<string, string>)
  }
  const bin = runtimeDshBin ? toUnpackedAsarPath(runtimeDshBin) : undefined
  if (bin) base.dshBin = bin
  // 提问回调：给了 SDK 才会在 initialize 声明 userQuestions 能力。
  // 审批（approvalRequests）刻意不开 —— 教师机危险工具已关闭，守住最小权限。
  if (opts.onUserQuestion) base.onUserQuestion = opts.onUserQuestion
  return base
}

/**
 * 把按需组件目录追加进 NODE_PATH（已有值时用分隔符续在后面）。
 * dsh-office-to-pdf 的平台包被移出安装包后靠它从 userData 解析。
 */
function applyExtraModulesPath(env: Record<string, string>): void {
  if (!runtimeExtraModulesDir) return
  const current = env.NODE_PATH
  env.NODE_PATH = current
    ? `${current}${delimiter}${runtimeExtraModulesDir}`
    : runtimeExtraModulesDir
}

/**
 * 生产路径唯一该用的构造入口：任何 dsh 子进程都先带上「关掉 harness 自带工具」
 * 那一层 patch，再带上「把 app 存过 key 的 provider 声明成 dsh 路由」那一层，
 * 最后才是调用方自己的层（agent 的 MCP 挂载）。少第一层，子进程就自带
 * bash/写文件/subagent；少第二层，initialize 会报 no adapter registered /
 * MISSING_CREDENTIAL —— 因为 dsh 的路由与凭据本来都要在它自己的配置里声明。
 *
 * patch 层顺序是 bundle → profile → --patch 且同 id 后写覆盖
 * （packages/boot/app-boot/src/profile.ts:11-13），所以调用方 patch 排在最后、
 * 优先级最高。
 *
 * 单测直接 new DshRuntime(createClient) 打桩，不必落盘。
 */
function mcpProcessEnv(
  mcp: { url: string; token: string } | { env: Record<string, string> } | undefined,
): Record<string, string> | undefined {
  if (!mcp) return undefined
  if ('env' in mcp) return mcp.env
  return { [EAA_MCP_URL_ENV]: mcp.url, [EAA_MCP_TOKEN_ENV]: mcp.token }
}

export function createDshRuntime(
  opts: Omit<ConstructorParameters<typeof DshRuntime>[0], 'patches'> & {
    patches?: string[]
    /**
     * 本轮教育工具端点。
     * `{ url, token }` 只连操行插件；`{ env }` 按插件约定注入各组地址，
     * 没出现的组保持关闭。
     */
    mcp?: { url: string; token: string } | { env: Record<string, string> }
    /**
     * 连接测试用：这把 key 还没进密钥库。只注入这一次子进程，
     * 不改共享的 providers patch。
     */
    probeCredential?: { providerId: string; apiKey: string }
    /** 这一次子进程只读这个目录里的 AGENTS.md。 */
    agentsHome?: string
  },
): DshRuntime {
  const cwd = opts.cwd ?? runtimeCwd
  const hardening = ensureEaaHardeningPatch(cwd, runtimeDshBin)
  // 官方目录已经描述的路由不写 models，否则会换成一份冻结目录。
  // 目录里没有的自建路由必须列出当前模型，否则请求报 has no configured model。
  const pinnedSource = runtimeRouteModel?.(opts.provider ?? '', opts.model ?? '')
  const pinnedEntry = dshRouteModelEntry(pinnedSource)
  const declared = providersToDeclare()
  const pinned =
    pinnedEntry && opts.provider
      ? { route: opts.provider, entry: pinnedEntry, api: pinnedSource?.api }
      : undefined
  // 共享 patch 只写已经存过 key 的 provider。探测用的那把还没入库，
  // 单独写一份排在后面的 patch，避免把「未保存的路由」留在共享文件里。
  const routing = dshProviderRouting(declared, pinned)
  // 凭据名和网关地址合并进官方 profile。目录里已有的路由不写 models。
  if (runtimeSdkHome) {
    const credentials: Record<string, ReturnType<typeof profileRouteFill>> = {}
    for (const [id, profile] of Object.entries(routing.profiles)) {
      const fill = profileRouteFill(profile)
      if (Object.keys(fill).length > 0) credentials[id] = fill
    }
    const sdkProfile = join(runtimeSdkHome, 'profiles', 'sdk')
    syncDshCredentialRoutes(sdkProfile, credentials)
    if (opts.provider && opts.model) {
      syncUncataloguedRouteModels(
        sdkProfile,
        [{ provider: opts.provider, model: opts.model }],
        describeConfiguredRouteModel,
      )
    }
  }
  const probeId = opts.probeCredential?.providerId
  const probeRouting =
    probeId && opts.probeCredential?.apiKey && !declared.includes(probeId)
      ? dshProviderRouting([...declared, probeId], pinned)
      : routing
  let probePatch: string | undefined
  let probeEnv: Record<string, string> | undefined
  const sdkProfile = runtimeSdkHome ? join(runtimeSdkHome, 'profiles', 'sdk') : ''
  if (opts.probeCredential?.apiKey) {
    const plan = probeCredentialPlan(probeRouting, opts.probeCredential)
    probeEnv = { [plan.envName]: opts.probeCredential.apiKey }
    if (plan.forcedProfiles) {
      const config = mergeProbeLlmConfig(readLlmRowConfig(sdkProfile), plan.forcedProfiles, {
        route: plan.route,
        envName: plan.envName,
      })
      probePatch = writeProviderPatchFile(cwd, plan.forcedProfiles, config)
    }
  }
  const credentialEnv = dshSubprocessEnv(
    sdkProfile
      ? withProfileCredentialRefs(routing.envNames, routing.profiles, readLlmProviders(sdkProfile))
      : routing.envNames,
  )
  const mcpEnv = mcpProcessEnv(opts.mcp)
  const agentsEnv = opts.agentsHome ? { DSH_AGENTS_HOME: opts.agentsHome } : undefined
  const env =
    mcpEnv || probeEnv || agentsEnv
      ? {
          ...(credentialEnv ?? (process.env as Record<string, string>)),
          ...(mcpEnv ?? {}),
          ...(probeEnv ?? {}),
          ...(agentsEnv ?? {}),
        }
      : credentialEnv
  const {
    mcp: _mcp,
    patches: callerPatches,
    probeCredential: _probe,
    agentsHome: _agentsHome,
    ...rest
  } = opts
  const runtime = new DshRuntime({
    ...rest,
    patches: [hardening, ...(probePatch ? [probePatch] : []), ...(callerPatches ?? [])],
    env,
  })
  if (probePatch) {
    const close = runtime.dispose.bind(runtime)
    runtime.dispose = async () => {
      try {
        await close()
      } finally {
        try {
          unlinkSync(probePatch)
        } catch {
          // 探测 patch 只服务这一次子进程，删不掉也不影响下次
        }
      }
    }
  }
  return runtime
}

export class DshRuntime {
  private client: DshClientLike | null = null
  private starting: Promise<DshClientLike> | null = null
  private restart: Promise<DshClientLike> | null = null
  private cancelRestart: (() => void) | null = null
  private resetBackoffWhenStable: (() => void) | null = null
  private unwatchClient: (() => void) | null = null
  private generation = 0
  private startingGeneration = 0
  private phase: DshSupervisorPhase = 'idle'
  private readonly backoff = createBackoffState({
    maxAttempts: DEFAULT_RECONNECT_DELAYS_MS.length,
  })
  private nextRetryAt: number | undefined
  private lastError: string | undefined
  /** 每代独立的失败与订阅；旧代退出不能关闭新代正在进行的运行。 */
  private readonly processFailures = new Map<number, Error>()
  private readonly processSubscriptions = new Map<number, Set<DshSubscriptionLike>>()
  private sessionSeq = 0
  private activeTurns = 0
  /** 会话键 → 稳定 sessionId（跨进程一致，dsh 据此持久化/恢复历史） */
  private readonly stableSessions = new Map<string, string>()
  /** 本进程已 resume 过的 sessionId：同进程后续轮 dsh 已持有上下文，无需再 resume */
  private readonly resumedSessions = new Set<string>()
  private idleGate: { promise: Promise<void>; release: () => void } = DshRuntime.openIdleGate()
  /** batch178: dispose 后不可重启(start 拒绝),见 dispose/start */
  private disposed = false

  private static openIdleGate() {
    let release = () => {}
    const promise = new Promise<void>((resolve) => {
      release = resolve
    })
    return { promise, release }
  }

  constructor(
    private readonly opts: {
      /** 省略时用 configureDshRuntime 注入的目录 */
      cwd?: string
      /**
       * initialize 是进程级握手，provider/model 由此一次性定死路由；
       * 跨 turn 换模型需要单独进程或等 dsh 暴露切换方法（SDK 目前无）。
       */
      provider?: string
      model?: string
      /**
       * 输出上限与推理档位同样在 initialize 定死（SDK 的 session/prompt 只有
       * content blocks，没有按请求覆盖的入口）。不在这里带上，调用方传的
       * maxTokens / thinking 就会被静默丢弃 —— 批改的控费与界面的推理档都会失效。
       */
      maxTokens?: number
      reasoningEffort?: string
      /**
       * 该 provider 的「凭据 + 路由配置」指纹（dshRouteFingerprint 算）。
       * key 与 baseURL/retry 都是 spawn 时经 env 与 patch 定死的，SDK 没有按请求
       * 换的入口 —— 不带进 pinned key，用户改了 key 或 Base URL 会继续用旧进程旧配置。
       */
      configFingerprint?: string
      /** 注入点：测试用假客户端；默认装载真实 SDK */
      createClient?: () => Promise<DshClientLike>
      /** 有序 cordis profile patch 文件（如 tool-bridge 生成的 eaa MCP 挂载） */
      patches?: string[]
      /**
       * 子进程环境。SDK 语义是**整体替换**父环境，所以由 createDshRuntime 负责
       * 合并出完整映射；省略即沿用 SDK 的默认继承。
       */
      env?: Record<string, string>
      /**
       * 启用「运行时向教师提问」（user-question/ask）。仅智能体链路开启；
       * 直连纯解析链路不开。审批（approval）始终不开，守住最小权限。
       */
      enableQuestions?: boolean
      /** 生命周期状态/事件接缝：测试与宿主观察用，不影响 client 协议。 */
      onSupervisorEvent?: (event: DshSupervisorEvent) => void
    },
  ) {}

  private get cwd(): string {
    return this.opts.cwd ?? runtimeCwd
  }

  /**
   * initialize 定死的路由。SDK 没有按请求换 provider/model/maxTokens/推理档的入口，
   * 所以调用方要换其中任何一个只能换子进程 —— 暴露这个键就是为了让上层据此重建。
   */
  get routeKey(): string {
    return dshPinnedKey({
      provider: this.opts.provider ?? '',
      model: this.opts.model ?? '',
      maxTokens: this.opts.maxTokens,
      reasoningEffort: this.opts.reasoningEffort,
      configFingerprint: this.opts.configFingerprint,
    })
  }

  get supervisorState(): DshSupervisorState {
    return {
      phase: this.phase,
      generation: this.generation,
      attempt: this.backoff.attempts,
      ...(this.nextRetryAt === undefined ? {} : { nextRetryAt: this.nextRetryAt }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  private emitSupervisor(event: DshSupervisorEvent): void {
    try {
      this.opts.onSupervisorEvent?.(event)
    } catch (err) {
      console.warn('[dsh] supervisor event listener failed:', err)
    }
  }

  private isCurrentGeneration(generation: number): boolean {
    return generation === this.generation && !this.disposed
  }

  private closeSubscriptions(generation: number): void {
    const subscriptions = this.processSubscriptions.get(generation)
    this.processSubscriptions.delete(generation)
    for (const sub of subscriptions ?? []) {
      try {
        sub.close()
      } catch {
        // 退出清理尽力而为；失败由 sub.next()/prompt 的拒绝继续传播
      }
    }
  }

  private scheduleRestart(generation: number, error: Error): void {
    if (this.disposed || generation !== this.generation || this.restart) return
    const delayMs = nextBackoffDelay(this.backoff)
    this.lastError = error.message
    if (delayMs === null) {
      this.phase = 'failed'
      this.nextRetryAt = undefined
      this.emitSupervisor({
        type: 'exhausted',
        generation,
        attempt: this.backoff.attempts,
        error: error.message,
      })
      return
    }
    this.phase = 'backoff'
    this.nextRetryAt = Date.now() + delayMs
    this.emitSupervisor({ type: 'backoff', generation, attempt: this.backoff.attempts, delayMs })
    let cancel = () => {}
    const waiting = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.cancelRestart = null
        resolve()
      }, delayMs)
      cancel = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    this.cancelRestart = cancel
    const restart = waiting.then(() => {
      if (!this.isCurrentGeneration(generation)) throw new Error('dsh 重启已取消')
      // 必须先摘掉自引用：start() 不能又拿到当前这个 restart promise。
      this.restart = null
      this.cancelRestart = null
      this.nextRetryAt = undefined
      return this.start()
    })
    this.restart = restart
    void restart.catch(() => undefined)
    void restart
      .finally(() => {
        if (this.restart === restart) {
          this.restart = null
          this.cancelRestart = null
          this.nextRetryAt = undefined
        }
      })
      .catch(() => undefined)
  }

  private handleProcessExit(client: DshClientLike, generation: number, exit: DshProcessExit): void {
    const error = dshProcessExitError(exit)
    const firstFailure = !this.processFailures.has(generation)
    // 空闲崩溃没有 turn 需要唤醒，不保留 Error；进行中/握手失败则保留到该代收尾。
    if (this.activeTurns > 0 || this.startingGeneration === generation) {
      this.processFailures.set(generation, error)
    }
    this.closeSubscriptions(generation)
    if (this.client === client) this.client = null
    if (this.startingGeneration === generation) {
      this.starting = null
      this.startingGeneration = 0
    }
    // 旧 client 的退出只清理自己的订阅，绝不能撤销新代或重新安排重启。
    if (!this.isCurrentGeneration(generation)) return
    this.resetBackoffWhenStable?.()
    this.resetBackoffWhenStable = null
    this.unwatchClient?.()
    this.unwatchClient = null
    this.resumedSessions.clear()
    this.phase = 'backoff'
    this.emitSupervisor({
      type: 'exit',
      generation,
      error: error.message,
      code: exit.code,
      signal: exit.signal,
    })
    void client.close().catch(() => undefined)
    if (firstFailure) this.scheduleRestart(generation, error)
  }

  /** 同一运行时只握手一次，多个 turn 复用同一子进程；崩溃后按原 opts 重建。 */
  private start(): Promise<DshClientLike> {
    if (this.disposed) return Promise.reject(new Error('dsh 运行时已关闭,请重建实例'))
    if (this.client) return Promise.resolve(this.client)
    if (this.starting) return this.starting
    if (this.restart) return this.restart
    // 自动重建达到上限后不继续刷进程；用户再次调用视为一次新的恢复意图。
    if (this.phase === 'failed') resetBackoff(this.backoff)

    const generation = ++this.generation
    this.startingGeneration = generation
    this.processFailures.delete(generation)
    this.lastError = undefined
    this.nextRetryAt = undefined
    this.phase = 'starting'
    this.emitSupervisor({ type: 'starting', generation })

    const starting = (async () => {
      const client = this.opts.createClient
        ? await this.opts.createClient()
        : new (await loadSdkClient())(
            dshLaunchOptions({
              cwd: this.cwd,
              patches: this.opts.patches,
              env: this.opts.env,
              ...(this.opts.enableQuestions
                ? {
                    onUserQuestion: (request, context) =>
                      requestAgentQuestion(
                        {
                          sessionId: request.sessionId,
                          questions: request.questions as AgentQuestionItem[],
                        },
                        context.signal,
                      ),
                  }
                : {}),
            }),
          )
      if (generation !== this.generation && !this.disposed) {
        try {
          await client.close()
        } catch {
          // 旧代必须收掉刚创建的进程
        }
        throw new Error('dsh 运行时已关闭,启动已取消')
      }
      const unwatch = watchClientProcess(client, (exit) =>
        this.handleProcessExit(client, generation, exit),
      )
      try {
        await client.initialize({
          cwd: this.cwd,
          provider: this.opts.provider ?? '',
          model: this.opts.model ?? '',
          ...(this.opts.maxTokens === undefined ? {} : { maxTokens: this.opts.maxTokens }),
          ...(this.opts.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: this.opts.reasoningEffort }),
        })
      } catch (err) {
        unwatch()
        try {
          await client.close()
        } catch {
          // 保留初始化失败作为主错误
        }
        if (this.activeTurns === 0) this.processFailures.delete(generation)
        throw err
      }
      if (!this.isCurrentGeneration(generation) || this.processFailures.has(generation)) {
        unwatch()
        try {
          await client.close()
        } catch {
          // 旧代不得成为可用 client
        }
        const failure = this.processFailures.get(generation)
        if (this.activeTurns === 0) this.processFailures.delete(generation)
        throw failure ?? new Error('dsh 运行时已关闭,启动已取消')
      }
      this.client = client
      this.unwatchClient = unwatch
      this.starting = null
      this.startingGeneration = 0
      this.phase = 'ready'
      this.lastError = undefined
      // 仅在稳定运行一段时间后重置预算，避免“起来即崩”绕过指数退避上限。
      this.resetBackoffWhenStable?.()
      const stableTimer = setTimeout(() => {
        this.resetBackoffWhenStable = null
        if (this.phase === 'ready') resetBackoff(this.backoff)
      }, DSH_SUPERVISOR_STABLE_RESET_MS)
      stableTimer.unref?.()
      this.resetBackoffWhenStable = () => clearTimeout(stableTimer)
      this.emitSupervisor({ type: 'ready', generation })
      return client
    })()
    this.starting = starting
    void starting.catch((err: unknown) => {
      if (this.starting !== starting) return
      this.starting = null
      this.startingGeneration = 0
      if (!this.disposed && this.isCurrentGeneration(generation)) {
        this.scheduleRestart(generation, toError(err))
      }
    })
    return starting
  }

  /** dsh 对未知 id 惰性创建 agent+session，故每个 turn 用新 id */
  private nextSessionId(): string {
    this.sessionSeq += 1
    return `eaa-${Date.now()}-${this.sessionSeq}`
  }

  /**
   * 会话键 → 稳定 sessionId。同一键在本进程内复用同一 id；id 由键确定性派生，
   * 跨进程（换模型/重启）也一致，dsh 的持久化存储据此 resume。
   */
  private sessionIdForKey(sessionKey: string): string {
    const existing = this.stableSessions.get(sessionKey)
    if (existing) return existing
    const safe = sessionKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'session'
    const id = `eaa-${safe}-${createHash('sha256').update(sessionKey).digest('hex').slice(0, 12)}`
    this.stableSessions.set(sessionKey, id)
    return id
  }

  /**
   * 对话历史 → 一段文本。
   *
   * SDK 的 session/prompt 没有「多条消息 + 角色」的入口，每个 turn 又是新 session
   * （dsh 对未知 id 惰性建 session），所以历史不会由 dsh 侧持有 —— 只发最后一条
   * user 文本等于「多轮对话没有上下文」。这里按出现顺序渲染整段对话。
   *
   * 只有一条消息时原样发送，不加角色前缀：绝大多数单轮调用（含首条提问）的 prompt
   * 内容因此逐字不变。
   */
  private static renderTranscript(messages: ReadonlyArray<{ role: string; content: string }>) {
    if (messages.length === 0) return ''
    if (messages.length === 1) return messages[0].content
    return messages
      .filter((m) => m.content.length > 0)
      .map((m) => `${m.role}: ${m.content}`)
      .join('\n')
  }

  private static buildBlocks(
    params: DshChatStreamParams,
    opts?: { nativeTranscript?: boolean },
  ): DshPromptBlock[] {
    const blocks: DshPromptBlock[] = []
    if (params.systemPrompt) blocks.push({ type: 'text', text: params.systemPrompt })
    if (params.blocks?.length) {
      blocks.push(...params.blocks)
    } else if (opts?.nativeTranscript) {
      // 原生会话：历史由 dsh 持久化持有，只发本轮最后一条 user 消息
      const lastUser = [...params.messages].reverse().find((m) => m.role === 'user')
      blocks.push({ type: 'text', text: lastUser?.content ?? '' })
    } else {
      blocks.push({ type: 'text', text: DshRuntime.renderTranscript(params.messages) })
    }
    return blocks
  }

  /**
   * 一轮 turn 的原始 SessionEvent 流，turn/end 后结束。
   * chatStream（渲染端 StreamEvent）与 agent 执行链路（AgentEvent）都从这里取数，
   * 避免同一份 dsh 事件被两套逻辑各自解析。
   */
  async *turnEvents(params: DshChatStreamParams): AsyncGenerator<DshSessionEvent> {
    this.activeTurns += 1
    try {
      for await (const event of this.rawTurnEvents(params)) yield event
    } finally {
      this.activeTurns -= 1
      if (this.activeTurns === 0) {
        for (const failedGeneration of this.processFailures.keys()) {
          if (failedGeneration !== this.startingGeneration)
            this.processFailures.delete(failedGeneration)
        }
        const gate = this.idleGate
        this.idleGate = DshRuntime.openIdleGate()
        gate.release()
      }
    }
  }

  /** 是否有 turn 正在进行（换路由时用来避免误杀流式中的会话） */
  get busy(): boolean {
    return this.activeTurns > 0
  }

  private async *rawTurnEvents(params: DshChatStreamParams): AsyncGenerator<DshSessionEvent> {
    const client = await this.start()
    const generation = this.generation
    const failure = this.processFailures.get(generation)
    if (failure) throw failure
    const sessionKey = params.sessionKey
    const sessionId = sessionKey ? this.sessionIdForKey(sessionKey) : this.nextSessionId()
    const throwIfFailed = () => {
      const processFailure = this.processFailures.get(generation)
      if (processFailure) throw processFailure
    }

    // 原生多轮：新进程首轮先恢复 dsh 持久化历史。resume 失败（无持久化/跨版本
    // 不兼容等）回退文本前缀老路径，对话不中断。同进程后续轮 dsh 已持有上下文。
    let nativeTranscript = false
    if (sessionKey && !this.resumedSessions.has(sessionId)) {
      try {
        if (client.resumeSession) await client.resumeSession(sessionId)
        nativeTranscript = true
      } catch (err) {
        throwIfFailed()
        console.warn(
          `[dsh] resumeSession(${sessionId}) 失败，回退文本前缀:`,
          err instanceof Error ? err.message : err,
        )
      }
      throwIfFailed()
      this.resumedSessions.add(sessionId)
    }

    // 会话工作目录：首轮 prompt 前绑给 dsh（产出归拢到该目录）。
    // 绑定失败不阻断对话 —— 目录只是产出落点，不是对话前提。
    if (params.workingDirectory && client.setWorkingDirectory) {
      try {
        await client.setWorkingDirectory(sessionId, params.workingDirectory)
      } catch (err) {
        throwIfFailed()
        console.warn(
          `[dsh] setWorkingDirectory(${sessionId}) 失败（忽略）:`,
          err instanceof Error ? err.message : err,
        )
      }
    }
    throwIfFailed()

    const isCommand = params.command === true && typeof client.request === 'function'

    // 指令路径同时收 session.event（指令生命周期 + 其启动的模型工作）与
    // session.query.completed（高层活动收尾，纯状态指令唯一的结束信号）。
    const sub = client.subscribe((n) => {
      if (sessionIdOf(n) !== sessionId) return false
      return n.method === 'session.event' || (isCommand && n.method === 'session.query.completed')
    })
    let subscriptions = this.processSubscriptions.get(generation)
    if (!subscriptions) {
      subscriptions = new Set()
      this.processSubscriptions.set(generation, subscriptions)
    }
    subscriptions.add(sub)

    let promptError: Error | null = null
    const dispatch = isCommand
      ? client.request?.('session/query', {
          sessionId,
          contentBlocks: DshRuntime.buildBlocks(params, { nativeTranscript }),
        })
      : client.prompt(sessionId, DshRuntime.buildBlocks(params, { nativeTranscript }))
    void Promise.resolve(dispatch)
      .then(() => undefined)
      .catch((err: unknown) => {
        promptError = this.processFailures.get(generation) ?? toError(err)
        // 唤醒仍等事件的 next()，否则会永久挂起
        sub.close()
      })

    try {
      for (;;) {
        let notification: DshNotification
        try {
          notification = await sub.next()
        } catch (err) {
          throw this.processFailures.get(generation) ?? promptError ?? toError(err)
        }
        throwIfFailed()
        // 指令高层活动收尾：纯状态指令到此结束（无 turn/end）。
        if (isCommand && notification.method === 'session.query.completed') break
        const event = (notification.params as unknown as DshSessionEventNotification)
          .event as DshSessionEvent
        yield event
        // 普通对话以 turn/end 收尾；指令路径以 completed 收尾（上面已 break），
        // 指令启动的模型工作的 turn/end 只透出、不提前结束（等 completed）。
        if (!isCommand && event.type === 'turn/end') break
      }
      if (promptError) throw promptError
    } finally {
      subscriptions.delete(sub)
      if (subscriptions.size === 0) this.processSubscriptions.delete(generation)
      sub.close()
    }
  }

  /**
   * 流式对话。一次 turn 可能有多个 step（模型调用 + 其工具执行），
   * 每个 assistant/message 各带 usage，因此这里累加、只在 turn/end 发一个
   * done；中途的 done 不透出（渲染端以 done 收尾）。
   */
  async *chatStream(params: DshChatStreamParams): AsyncGenerator<StreamEvent> {
    yield { type: 'start', model: params.modelId, provider: params.providerId }

    const usage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }
    let turnFailed = false

    for await (const event of this.turnEvents(params)) {
      // 先映射再判收尾：turn/end 的 aborted/error 由 mapper 翻成 error 事件；
      // error 事件按流透出（渲染端据此提示重试），其后不再补 done。
      for (const mapped of mapDshSessionEvent(event)) {
        if (mapped.type === 'done') {
          usage.inputTokens += mapped.usage.inputTokens
          usage.outputTokens += mapped.usage.outputTokens
          usage.cacheReadTokens += mapped.usage.cacheReadTokens
          usage.cacheWriteTokens += mapped.usage.cacheWriteTokens
          continue
        }
        if (mapped.type === 'error') turnFailed = true
        yield mapped
      }
    }
    if (!turnFailed) yield { type: 'done', usage, cost: 0 }
  }

  async dispose(): Promise<void> {
    // 先失效 generation，再关 child；旧代初始化完成/退出都不能改写新状态。
    if (!this.disposed) {
      this.disposed = true
      this.generation += 1
      this.phase = 'disposed'
      this.nextRetryAt = undefined
      this.emitSupervisor({ type: 'disposed', generation: this.generation })
    }
    this.cancelRestart?.()
    this.cancelRestart = null
    this.restart = null
    this.resetBackoffWhenStable?.()
    this.resetBackoffWhenStable = null
    this.unwatchClient?.()
    this.unwatchClient = null
    const pending = this.starting
    const client = this.client
    this.client = null
    this.starting = null
    this.startingGeneration = 0
    if (client && this.activeTurns > 0) {
      this.processFailures.set(this.generation - 1, new Error('dsh 运行时已关闭，当前运行已中止'))
    }
    for (const generation of this.processSubscriptions.keys()) this.closeSubscriptions(generation)
    if (client) {
      try {
        await client.close()
      } catch {
        // 关停失败不抛:退出/切路由路径不能让 UI 卡住
      }
    }
    if (pending) {
      try {
        await pending
      } catch {
        // start 内部已按其分支清理(初始化失败/关闭中取消)
      }
    }
  }

  /** 等本轮 turn 收尾后再关停（SDK 关停没有「只停这一轮」的粒度） */
  async disposeWhenIdle(): Promise<void> {
    while (this.activeTurns > 0) await this.idleGate.promise
    await this.dispose()
  }
}
