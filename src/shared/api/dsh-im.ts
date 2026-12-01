// =============================================================
// IPC API 类型 — 连接中心里的 dsh-im 面板
// =============================================================

export interface DshImBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface DshImOpenResult {
  ok: boolean
  /** 固定同源入口；内部带 token 的宿主 URL 不进入 React。 */
  url?: '/im/'
  error?: string
}

export interface DshImShowResult {
  ok: boolean
  error?: string
}

export type DshImHostPhase = 'idle' | 'opening' | 'ready' | 'backoff' | 'failed' | 'stopped'

export interface DshImHostStatus {
  phase: DshImHostPhase
  generation: number
  attempt: number
  nextRetryAt?: number
  lastError?: string
  ready: boolean
  url?: '/im/'
  install?: EducationPluginInstall
}

/**
 * 连接中心启动各阶段进度。依赖已随包分发，正常首开不联网；只有组件损坏
 * 走在线修复时才有事件，面板据此显示状态而不是静默等待。
 */
export interface DshImBootProgress {
  phase: 'deps' | 'plugins' | 'web'
  /** 面板可直接展示的一行状态（pnpm 输出行或阶段描述）。 */
  message: string
}

/** 插件中心用的接入状态。true 表示安装戳和当前插件版本一致。 */
export interface EducationPluginInstall {
  /** 连接中心 web profile 上的 dsh-im */
  im: boolean
  /** 教师对话和连接中心都装上了花名册 */
  roster: boolean
  grades: boolean
  grading: boolean
  /** 操行工具（eaa-tools） */
  conduct: boolean
  /** 实验室台账（eaa-lab） */
  lab: boolean
}

export interface DshImAPI {
  /** 启动内部 Host；只返回固定 /im/ 同源入口，绝不返回 token。 */
  open: () => Promise<DshImOpenResult>
  status: () => Promise<DshImHostStatus>
  stop: () => Promise<{ ok: boolean }>
  /** 桌面可选 WebContentsView 优化，不是正常 Web 流程的前置条件。 */
  show: (bounds: DshImBounds) => Promise<DshImShowResult>
  hide: () => Promise<void>
  /** 桌面子视图里按下 Esc 时通知面板关闭 */
  onClosed: (callback: () => void) => () => void
  /** 读本机 sdk / web 安装戳，不触发安装 */
  pluginInstall: () => Promise<EducationPluginInstall>
  /** 启动阶段进度（依赖下载/插件安装/web 起动），面板加载态显示用 */
  onProgress: (callback: (progress: DshImBootProgress) => void) => () => void
  /** 安装状态与 progress/closed 一样从 Host 事件统一扇出。 */
  onInstall: (callback: (install: EducationPluginInstall) => void) => () => void
}
