// scripts/lib/im-panel-probe.mjs 的类型声明。
// 这个库被 tests/main/dsh-dist-boot.test.ts import(tsc 不检查 tests/,这里是为了编辑器与以后的 src 用例)。
// 库里新增导出而这里没跟上时,用到的对方会报「没有这个导出」—— 以库为准,在这里补上。

/**
 * 探针走的一步:name 兼作截图文件名;clickText 按可见文字点最内层的元素,
 * clickLabel 按可访问名称(aria-label / title / 可见文字,整字相等)点按钮。不按像素坐标。
 */
export type PanelStep = {
  name: string
  clickText?: string
  clickLabel?: string
  /** 这一步之后页面上至少要有几个输入框(表单页才算渲染出来) */
  minInputs?: number
}

export type PanelPageState = {
  title: string
  dimPage: number
  dimLayout: number
  dimRail: number
  inputs: number
  buttons: number
  text: string
  error?: string
}

export type PanelStepResult = {
  name: string
  /** 点了什么;'NOT FOUND' / 'ACTION FAILED: …' 表示这一步没点成 */
  action: string
  errorsAfter: number
  newErrors: string[]
  screenshot: boolean
  state: PanelPageState | null
}

export type PanelProbeResult = {
  steps: PanelStepResult[]
  exceptions: string[]
  consoleErrors: string[]
  logErrors: string[]
  httpErrors: string[]
  failed: string[]
  urls: string[]
  elapsedMs: number
}

export const CHANNEL_LABELS: string[]
export const PANEL_STEPS: PanelStep[]
export const REQUIRED_TEXT: string[]
/** 探针自己的浏览器语言,钉成中文:探针认的文案是中文的,而前端的界面语言跟着浏览器语言走。 */
export const PANEL_LANGUAGE: string
/** 探针页面的视口尺寸(CSS 像素),经 CDP 的设备度量覆盖钉死,不继承窗口与系统缩放。 */
export const PROBE_VIEWPORT: { readonly width: number; readonly height: number }
/** 起探针 Electron 的命令行(入口脚本、语言开关、调试端口、用户目录)。纯函数,不落盘。 */
export function electronArgs(options: { port: number; userDataDir: string }): string[]
/** 仓库里那份 Electron 的可执行文件。 */
export function electronBinary(): string
/** 起隐藏窗口、经 CDP 按 PANEL_STEPS 点一遍。Electron 起不来 / 连不上 CDP 直接抛。 */
export function probeImPanel(options: {
  url: string
  outDir: string
  waitMs?: number
  electron?: string
  env?: NodeJS.ProcessEnv
}): Promise<PanelProbeResult>
/** 判定:面板出现、入口文字在、每一步都点得到、全程零报错。 */
export function judgePanel(result: PanelProbeResult): { ok: boolean; problems: string[] }
