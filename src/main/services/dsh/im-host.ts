// =============================================================
// 连接中心的 dsh-im 宿主
//
// dsh-im 的管理面板是 DSH 客户端插件（dshImClient.render），
// 不能拆进教育参谋自己的 React 树。这里按官方接入方式做：
//   1. 把 vendor/dsh-im 和 integrations/eaa-panel 的 link: 直接写进 web profile（不跑官方 plugin add）
//   2. 起 `dsh web --no-open`，带上加固补丁，以及调用方准备的模型密钥和教育工具
//   3. 主进程通过固定 /im/* 同源代理提供页面；桌面 WebContentsView 仅作可选优化
//   打包态的运行时归档只留连接中心用得到的官方界面包（DSH_CORE_RUNTIME.md §3.2）；
//   归档里没有的那些，对应的行由 im-host-ui.ts 按 runtimeManifestPath 里的清单停用。
//
// SDK 子进程仍走单独的 userData 工作目录；这个 Web 宿主用自己的 DSH_HOME，
// 避免插件安装写进教师机器上已有的 ~/.dsh。
// =============================================================

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EducationPluginInstall } from '@shared/api/dsh-im'
import { atomicWriteSync } from '../../utils/atomic-write'
import {
  createBackoffState,
  DEFAULT_RECONNECT_DELAYS_MS,
  nextBackoffDelay,
  resetBackoff,
} from '../channels/adapters/_shared/reconnect'
import { dshRuntimeVersion } from './dsh-version'
import { ensureEaaHardeningPatch } from './hardening'
import { ensureEaaHostUiPatch, readUiRowsDisabled } from './im-host-ui'
import { ensureOfficialPresetLock } from './im-preset'
import { DSH_IM_VERSION, dshWebLaunchArgs, parseDshWebAnnouncement } from './im-url'
import { ensureProfileHasEaaTools } from './plugin-install'
import { materializeProfileLinks, profileLinksCurrent } from './plugin-links'
import { dshChildEnv } from './pnpm-env'
import { ensureEaaWelcomeNoticePatch } from './welcome-notice'

export const DSH_IM_STAMP = 'eaa-dsh-im.stamp'
/** 改面板插件时bump，已有 DSH_HOME 会重装。 */
export const DSH_IM_INSTALL_STAMP = `${DSH_IM_VERSION}+panel1`
const WEB_URL_TIMEOUT_MS = 120_000
const DSH_IM_STABLE_RESET_MS = 60_000

/**
 * 连接中心启动各阶段的进度。依赖已随包分发，正常首开直接命中标记、不联网。
 * 安装包损坏时不再调用 pnpm，直接要求重装。
 */
export interface DshImBootProgress {
  phase: 'deps' | 'plugins' | 'web'
  /** 面板可直接展示的一行状态（阶段描述或错误原因）。 */
  message: string
}

export type DshImHostEvent =
  | { type: 'progress'; progress: DshImBootProgress }
  | { type: 'closed'; reason?: string }
  | { type: 'install'; install: EducationPluginInstall }

export interface DshImHostStatus extends DshImHostSupervisorState {
  ready: boolean
  /** 只暴露同源入口；带 token 的宿主 URL 永远留在主进程。 */
  url?: '/im/'
  install?: EducationPluginInstall
}

const hostEventListeners = new Set<(event: DshImHostEvent) => void>()

/** 宿主生命周期事件的单一出口；IPC/Web 事件接线只订阅这里。 */
export function onDshImHostEvent(listener: (event: DshImHostEvent) => void): () => void {
  hostEventListeners.add(listener)
  return () => hostEventListeners.delete(listener)
}

export function emitDshImHostEvent(event: DshImHostEvent): void {
  for (const listener of hostEventListeners) {
    try {
      listener(event)
    } catch (err) {
      console.warn('[dsh-im] host event listener failed:', err)
    }
  }
}

export interface DshImOpenResult {
  ok: boolean
  url?: string
  error?: string
}

export type DshImHostPhase = 'idle' | 'opening' | 'ready' | 'backoff' | 'failed' | 'stopped'

export interface DshImHostSupervisorState {
  phase: DshImHostPhase
  generation: number
  attempt: number
  nextRetryAt?: number
  lastError?: string
}

export type DshImHostSupervisorEvent =
  | { type: 'opening' | 'ready' | 'stopped'; generation: number }
  | {
      type: 'exit'
      generation: number
      error: string
      code: number | null
      signal: NodeJS.Signals | null
    }
  | { type: 'backoff'; generation: number; attempt: number; delayMs: number }
  | { type: 'exhausted'; generation: number; attempt: number; error: string }

export interface DshImLaunchPrep {
  patches: string[]
  env: Record<string, string>
  instructions: string
  /** 这次准备的教育技能目录。官方预设的 skill-filesystem 也钉在这里。 */
  skillDir?: string
}

export interface DshImWebHostOptions {
  home: string
  dshBin: string
  imDir: string
  /** vendor/eaa-tools，用 link: 装进 web profile。 */
  toolsDir: string
  execPath: string
  electronAsNode: boolean
  env?: NodeJS.ProcessEnv
  /** 按需组件目录（office-kit）：web 子进程经 NODE_PATH 解析 libreoffice-kit。 */
  extraModulesDir?: string
  /** 在 dsh web 起来之前准备模型密钥、教育工具和 AGENTS.md。 */
  prepareLaunch?: (patchDir: string) => Promise<DshImLaunchPrep>
  /** 进程退出时撤掉教育工具端点。重复调用应当无事发生。 */
  releaseLaunch?: () => Promise<void>
  /** 启动阶段进度（依赖下载/插件安装/web 起动），面板据此显示状态。 */
  onProgress?: (progress: DshImBootProgress) => void
  /** 子进程生命周期；IPC 层据此清 boot/pageLoad/view 缓存。 */
  onSupervisorEvent?: (event: DshImHostSupervisorEvent) => void
  /** 已安装状态，与 progress/closed 一样从宿主事件统一出口。 */
  readInstallStatus?: () => EducationPluginInstall
  /**
   * 运行时清单（打包态是 resources/config/dsh-runtime.json）。打包时官方界面包只留连接中心
   * 用到的那几个，要停用的行记在清单的 uiRowsDisabled 里，启动时据此生成补丁（im-host-ui.ts）。
   * 不给（开发态直接跑 node_modules）就不生成，官方界面原样都在。
   */
  runtimeManifestPath?: string
}

export class DshImWebHost {
  private child: ChildProcess | null = null
  private url: string | null = null
  private pending: Promise<DshImOpenResult> | null = null
  private launchEnv: Record<string, string> = {}
  private generation = 0
  /** stop 会使进行中的 boot 作废；可重开，因此不是 terminal disposed。 */
  private epoch = 0
  private phase: DshImHostPhase = 'idle'
  private readonly backoff = createBackoffState({
    maxAttempts: DEFAULT_RECONNECT_DELAYS_MS.length,
  })
  private nextRetryAt: number | undefined
  private lastError: string | undefined
  private cancelWait: (() => void) | null = null
  private cancelPending: ((error: Error) => void) | null = null
  private resetBackoffWhenStable: (() => void) | null = null

  constructor(private readonly opts: DshImWebHostOptions) {}

  get supervisorState(): DshImHostSupervisorState {
    return {
      phase: this.phase,
      generation: this.generation,
      attempt: this.backoff.attempts,
      ...(this.nextRetryAt === undefined ? {} : { nextRetryAt: this.nextRetryAt }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  private emitSupervisor(event: DshImHostSupervisorEvent): void {
    try {
      this.opts.onSupervisorEvent?.(event)
    } catch (err) {
      console.warn('[dsh-im] supervisor event listener failed:', err)
    }
    if (event.type === 'exit' || event.type === 'stopped') {
      emitDshImHostEvent({
        type: 'closed',
        reason: event.type === 'exit' ? event.error : undefined,
      })
    }
  }

  private emitProgress(progress: DshImBootProgress): void {
    emitDshImHostEvent({ type: 'progress', progress })
    this.opts.onProgress?.(progress)
  }

  status(): DshImHostStatus {
    let install: EducationPluginInstall | undefined
    try {
      install = this.opts.readInstallStatus?.()
    } catch (err) {
      console.warn('[dsh-im] read install status failed:', err)
    }
    return {
      ...this.supervisorState,
      ready: this.phase === 'ready' && Boolean(this.url && this.child),
      ...(this.phase === 'ready' ? { url: '/im/' as const } : {}),
      ...(install ? { install } : {}),
    }
  }

  /** 仅供主进程固定代理/桌面子视图读取；不得序列化进 React。 */
  getUpstreamUrl(): string | null {
    return this.phase === 'ready' && this.child ? this.url : null
  }

  emitInstallStatus(): void {
    try {
      const install = this.opts.readInstallStatus?.()
      if (install) emitDshImHostEvent({ type: 'install', install })
    } catch (err) {
      console.warn('[dsh-im] read install status failed:', err)
    }
  }

  async open(): Promise<DshImOpenResult> {
    if (this.url && this.child) return { ok: true, url: this.url }
    if (this.pending) return this.pending
    if (this.phase === 'failed') resetBackoff(this.backoff)
    const epoch = this.epoch
    const pending = this.boot(epoch)
    this.pending = pending
    void pending
      .finally(() => {
        if (this.pending === pending) this.pending = null
      })
      .catch(() => undefined)
    return pending
  }

  /**
   * 闲时确认随包依赖还在。缺了只记一条警告，打开连接中心时再明确要求重装。
   */
  async prewarmDeps(): Promise<void> {
    try {
      await this.ensurePluginDeps()
    } catch (err) {
      console.warn('[dsh-im] 预热依赖失败（打开连接中心时会重试）:', err)
    }
  }

  async stop(): Promise<void> {
    const child = this.child
    this.epoch += 1
    this.generation += 1
    this.child = null
    this.url = null
    this.launchEnv = {}
    this.pending = null
    this.cancelWait?.()
    this.cancelWait = null
    this.cancelPending?.(new Error('dsh web 启动已取消'))
    this.cancelPending = null
    this.resetBackoffWhenStable?.()
    this.resetBackoffWhenStable = null
    this.nextRetryAt = undefined
    this.lastError = undefined
    this.phase = 'stopped'
    if (child) {
      await new Promise<void>((resolve) => {
        if (child.exitCode != null || child.signalCode != null) {
          resolve()
          return
        }
        const timer = setTimeout(() => resolve(), 3000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
        child.kill()
      })
    }
    await this.opts.releaseLaunch?.()
    this.emitSupervisor({ type: 'stopped', generation: this.generation })
  }

  private async boot(epoch: number): Promise<DshImOpenResult> {
    const ensureCurrent = () => {
      if (epoch !== this.epoch) throw new Error('dsh web 启动已取消')
    }
    if (this.phase === 'backoff' && this.nextRetryAt !== undefined) {
      const delayMs = Math.max(0, this.nextRetryAt - Date.now())
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.cancelWait = null
          resolve()
        }, delayMs)
        this.cancelWait = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      ensureCurrent()
    }
    if (!this.opts.dshBin || !existsSync(this.opts.dshBin)) {
      return {
        ok: false,
        error: `还没有可用的 dsh 可执行文件（${dshRuntimeVersion()} 依赖尚未装完）`,
      }
    }
    if (!existsSync(join(this.opts.imDir, 'package.json'))) {
      return { ok: false, error: `找不到 dsh-im 插件目录：${this.opts.imDir}` }
    }
    const panelDir = join(this.opts.imDir, 'integrations', 'eaa-panel')
    if (!existsSync(join(panelDir, 'package.json'))) {
      return { ok: false, error: `找不到 IM 侧栏插件：${panelDir}` }
    }
    mkdirSync(this.opts.home, { recursive: true })
    try {
      await this.ensurePluginDeps()
      await this.ensurePlugins(panelDir)
      await this.ensureEducationPlugin()
      const patchDir = join(this.opts.home, 'patches')
      mkdirSync(patchDir, { recursive: true })
      const hardening = ensureEaaHardeningPatch(patchDir, this.opts.dshBin)
      const welcome = ensureEaaWelcomeNoticePatch(patchDir, this.opts.dshBin)
      const prepared = await this.opts.prepareLaunch?.(patchDir)
      ensureCurrent()
      this.launchEnv = prepared?.env ?? {}
      if (prepared?.instructions.trim()) {
        atomicWriteSync(join(this.opts.home, 'AGENTS.md'), prepared.instructions, 'utf8')
      }
      const presetLock = ensureOfficialPresetLock(patchDir, this.opts.dshBin)
      // 官方界面行的停用放在最后一份:它只写 disabled,后写才压得住前面任何一份补丁对同一行的改写
      const hostUi = ensureEaaHostUiPatch(
        patchDir,
        readUiRowsDisabled(this.opts.runtimeManifestPath),
      )
      const url = await this.startWeb(
        [
          hardening,
          welcome,
          ...(prepared?.patches ?? []),
          ...(presetLock ? [presetLock] : []),
          ...(hostUi ? [hostUi] : []),
        ],
        epoch,
      )
      ensureCurrent()
      return { ok: true, url }
    } catch (err) {
      if (epoch === this.epoch) await this.opts.releaseLaunch?.()
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, error: message }
    }
  }

  /**
   * 依赖随安装包分发。qrcode 标记在位就继续；缺失说明安装包损坏。
   * 教师机器不再跑 pnpm，避免在没有包管理器时卡住或改写 DSH 的依赖树。
   */
  private async ensurePluginDeps(): Promise<void> {
    if (existsSync(join(this.opts.imDir, 'node_modules', 'qrcode', 'package.json'))) return
    throw new Error('连接中心组件不完整（缺少随包依赖）。请重新安装应用，不要在本机用 pnpm 补装。')
  }

  private async ensurePlugins(panelDir: string): Promise<void> {
    const stampPath = join(this.opts.home, DSH_IM_STAMP)
    const plugins = [{ dir: this.opts.imDir }, { dir: panelDir }]
    if (
      existsSync(stampPath) &&
      readFileSync(stampPath, 'utf8').trim() === DSH_IM_INSTALL_STAMP &&
      profileLinksCurrent({ home: this.opts.home, profile: 'web', plugins })
    ) {
      return
    }
    this.emitProgress({ phase: 'plugins', message: '正在把连接中心装进 dsh…' })
    materializeProfileLinks({ home: this.opts.home, profile: 'web', plugins })
    atomicWriteSync(stampPath, `${DSH_IM_INSTALL_STAMP}\n`, 'utf8')
  }

  private async ensureEducationPlugin(): Promise<void> {
    await ensureProfileHasEaaTools({
      home: this.opts.home,
      profile: 'web',
      toolsDir: this.opts.toolsDir,
      dshBin: this.opts.dshBin,
      execPath: this.opts.execPath,
      electronAsNode: this.opts.electronAsNode,
      env: this.opts.env,
    })
  }

  private startWeb(patches: string[], epoch: number): Promise<string> {
    return new Promise((resolve, reject) => {
      this.emitProgress({ phase: 'web', message: '正在启动连接中心…' })
      let child: ChildProcess
      try {
        child = spawn(this.opts.execPath, [this.opts.dshBin, ...dshWebLaunchArgs(patches)], {
          cwd: this.opts.home,
          env: this.childEnv(),
          windowsHide: true,
        })
      } catch (err) {
        this.phase = 'failed'
        this.lastError = err instanceof Error ? err.message : String(err)
        reject(err)
        return
      }
      const generation = ++this.generation
      this.child = child
      this.url = null
      this.phase = 'opening'
      this.lastError = undefined
      this.nextRetryAt = undefined
      this.emitSupervisor({ type: 'opening', generation })
      const isCurrent = () =>
        epoch === this.epoch && generation === this.generation && this.child === child
      let buffer = ''
      let settled = false
      let terminated = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.cancelPending === cancel) this.cancelPending = null
        fn()
      }
      const cancel = (error: Error) => finish(() => reject(error))
      this.cancelPending = cancel
      const terminate = (error: Error, code: number | null, signal: NodeJS.Signals | null) => {
        if (terminated) return
        terminated = true
        if (!isCurrent()) return
        this.epoch += 1
        this.pending = null
        const detail = buffer.trim().slice(-800)
        this.child = null
        this.url = null
        this.launchEnv = {}
        this.resetBackoffWhenStable?.()
        this.resetBackoffWhenStable = null
        this.lastError = error.message
        if (code && code !== 0) {
          console.error(
            `[dsh-im] ${this.opts.execPath} exited ${code}${detail ? `: ${detail}` : ''}`,
          )
        }
        void this.opts.releaseLaunch?.()
        const delayMs = nextBackoffDelay(this.backoff)
        if (delayMs === null) {
          this.phase = 'failed'
          this.nextRetryAt = undefined
        } else {
          this.phase = 'backoff'
          this.nextRetryAt = Date.now() + delayMs
        }
        // 先完成本代全部状态变更，再通知外部；监听者同步重开也不会被旧代覆盖。
        this.emitSupervisor({ type: 'exit', generation, error: error.message, code, signal })
        if (generation === this.generation) {
          if (delayMs === null) {
            this.emitSupervisor({
              type: 'exhausted',
              generation,
              attempt: this.backoff.attempts,
              error: error.message,
            })
          } else {
            this.emitSupervisor({
              type: 'backoff',
              generation,
              attempt: this.backoff.attempts,
              delayMs,
            })
          }
        }
        finish(() => reject(error))
      }
      const timer = setTimeout(() => {
        if (!isCurrent()) return
        terminated = true
        const error = new Error('dsh web 在 120 秒内没有打印访问地址')
        this.epoch += 1
        this.generation += 1
        this.pending = null
        this.child = null
        this.url = null
        this.launchEnv = {}
        this.phase = 'failed'
        this.lastError = error.message
        child.kill()
        void this.opts.releaseLaunch?.()
        this.emitSupervisor({
          type: 'exit',
          generation,
          error: error.message,
          code: null,
          signal: null,
        })
        finish(() => reject(error))
      }, WEB_URL_TIMEOUT_MS)
      const onChunk = (chunk: string) => {
        if (!isCurrent() || settled || terminated) return
        buffer += chunk
        const url = parseDshWebAnnouncement(buffer)
        if (!url) return
        this.url = url
        this.phase = 'ready'
        this.lastError = undefined
        this.nextRetryAt = undefined
        this.resetBackoffWhenStable?.()
        const stableTimer = setTimeout(() => {
          this.resetBackoffWhenStable = null
          if (this.phase === 'ready') resetBackoff(this.backoff)
        }, DSH_IM_STABLE_RESET_MS)
        stableTimer.unref?.()
        this.resetBackoffWhenStable = () => clearTimeout(stableTimer)
        this.emitSupervisor({ type: 'ready', generation })
        this.emitInstallStatus()
        finish(() => resolve(url))
      }
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', onChunk)
      child.stderr?.on('data', onChunk)
      child.once('error', (err) => {
        terminate(err, null, null)
      })
      child.once('exit', (code, signal) => {
        const detail = buffer.trim().slice(-800)
        terminate(
          new Error(
            `dsh web 在打印地址前退出，code=${code ?? 'null'}${detail ? `: ${detail}` : ''}`,
          ),
          code,
          signal,
        )
      })
    })
  }

  private childEnv(): NodeJS.ProcessEnv {
    // launchEnv（模型密钥、教育工具端点）叠在宿主环境上，再交给公共构造：
    // DSH_HOME / ELECTRON_RUN_AS_NODE / 把随包 pnpm 前置进 PATH。
    return dshChildEnv({
      home: this.opts.home,
      dshBin: this.opts.dshBin,
      execPath: this.opts.execPath,
      electronAsNode: this.opts.electronAsNode,
      env: { ...(this.opts.env ?? process.env), ...this.launchEnv },
      extraModulesDir: this.opts.extraModulesDir,
    })
  }
}
