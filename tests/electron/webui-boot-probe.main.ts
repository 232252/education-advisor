// Test-only Electron entry. Runs production protocol/host/gateway/handlers in a
// real BrowserWindow with no preload. Never imported by the application build.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto'
import { writeSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'

const marker = 'EA_WEBUI_BOOT_PROBE'
console.error(`${marker}: entry loaded pid=${process.pid}`)
const rootDir = process.env.EA_PROBE_ROOT
const rendererRoot = process.env.EA_PROBE_RENDERER_ROOT
const repoRoot = process.env.EA_PROBE_REPO_ROOT
if (!rootDir || !rendererRoot || !repoRoot) throw new Error(`${marker}: missing probe paths`)

// The test bundle lives in dist/main, but production dev startup resolves
// vendor/dsh-im from the repository root. Patch only this test process before
// importing business modules; no renderer or production code is changed.
app.getAppPath = () => repoRoot

// EA_PROBE_SHOTS=1 时截图窗口摆在屏幕外。Chromium 默认把这种窗口算作「被遮挡」: 渲染进程被节流、
// 不再出新帧, capturePage 拿到的是上一屏的画面 (页面量的是对的, 图却是上一页的)。
// 只在截图模式下、只在这个测试进程里关掉这几项节流; 产品代码不涉及。
if (process.env.EA_PROBE_SHOTS === '1') {
  for (const flag of ['disable-features=CalculateNativeWinOcclusion', 'disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding', 'disable-background-timer-throttling']) {
    app.commandLine.appendSwitch(flag)
  }
}

const userData = path.join(rootDir, 'profile')
app.setPath('userData', userData)

// Count callbacks delivered through Electron's native ipcMain transport. The
// production WebUI gateway calls the same registered handlers in-process.
let nativeIpcCalls = 0
const nativeChannels: string[] = []
const originalHandle = ipcMain.handle.bind(ipcMain)
const originalOn = ipcMain.on.bind(ipcMain)
ipcMain.handle = ((channel: string, listener: (...args: any[]) => any) => {
  nativeChannels.push(`handle:${channel}`)
  return originalHandle(channel, (event, ...args) => {
    nativeIpcCalls += 1
    return listener(event, ...args)
  })
}) as typeof ipcMain.handle
ipcMain.on = ((channel: string, listener: (...args: any[]) => any) => {
  nativeChannels.push(`on:${channel}`)
  return originalOn(channel, (event, ...args) => {
    nativeIpcCalls += 1
    return listener(event, ...args)
  })
}) as typeof ipcMain.on

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/**
 * console-message 的 level:Electron 45 起是字符串('error'),旧版是数字(3 = error)。两种都认——
 * 只比数字的那一版在 Electron 45 下永远不成立,「浏览器拦了东西 / 控制台报错」那几项检查一直在收集空列表。
 */
const isErrorLevel = (level: unknown): boolean => level === 'error' || level === 3
async function withTimeout<T>(promise: Promise<T>, label: string, ms = 30_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${marker}: timeout: ${label}`)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

let win: BrowserWindow | undefined
let host: Awaited<ReturnType<typeof import('../../src/main/services/internal-host-service').InternalHostService.prototype.start>> | undefined
let hostService: import('../../src/main/services/internal-host-service').InternalHostService | undefined
let agentService: import('../../src/main/services/agent-service').agentService | undefined
let networkRequests: Array<{ url: string; status?: number; type?: string }> = []
let websockets: Array<{ url: string; status?: number }> = []
let redirects: Array<{ status?: number; to: string }> = []
let imExchanges: Array<Record<string, unknown>> = []
let rendererErrors: string[] = []
let probePort: number | undefined
let fixtureDir: string | undefined
let remoteGateway: { close: () => Promise<void> } | undefined
let relayStandIn: http.Server | undefined
let phoneWin: BrowserWindow | undefined
let relayServer: ChildProcess | undefined
let relayAgent: ChildProcess | undefined
let relayGateway: { close: () => Promise<void> } | undefined
let relayWin: BrowserWindow | undefined
let reopenWin: BrowserWindow | undefined

async function freePort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = (server.address() as net.AddressInfo).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

async function waitHttpOk(url: string, label: string, ms = 20_000): Promise<void> {
  await withTimeout(
    (async () => {
      for (;;) {
        try {
          if ((await fetch(url)).ok) return
        } catch {}
        await sleep(100)
      }
    })(),
    label,
    ms,
  )
}

/** Agent 的 stdout 是一行一个 JSON 事件(remote-access-probe 同一口径)。 */
function readLines(child: ChildProcess, onLine: (line: string) => void): void {
  let buffer = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk
    for (;;) {
      const index = buffer.indexOf('\n')
      if (index < 0) break
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) onLine(line)
    }
  })
}

async function stopRelayProcesses(): Promise<void> {
  try { if (relayWin && !relayWin.isDestroyed()) relayWin.destroy() } catch {}
  relayWin = undefined
  try { if (reopenWin && !reopenWin.isDestroyed()) reopenWin.destroy() } catch {}
  reopenWin = undefined
  try { if (relayAgent && relayAgent.exitCode === null) relayAgent.kill() } catch {}
  relayAgent = undefined
  try { if (relayServer && relayServer.exitCode === null) relayServer.kill() } catch {}
  relayServer = undefined
  try { await relayGateway?.close() } catch {}
  relayGateway = undefined
}

/**
 * Independent HTTPS WebUI surface, loaded in a real no-preload BrowserWindow.
 * Nothing here is used by production: the gateway, credentials, uploads and
 * certificate verifier all belong exclusively to this probe session.
 */
/** 紧凑布局逐页扫描要走的全部路由 (ADR 0015)。 */
const COMPACT_ROUTES = ['/dashboard', '/chat', '/students', '/academics', '/classes', '/grading', '/lab', '/agents', '/models', '/skills', '/scheduler', '/privacy', '/reports', '/settings'] as const

/** 紧凑布局逐页扫描的视口: 两档手机, 加一档平板竖屏 (iPad Air, ADR 0025)。 */
const COMPACT_VIEWPORTS = [
  [390, 844],
  [375, 667],
  [820, 1180],
] as const

/**
 * 紧凑布局的判据直接从渲染层源码里读 (hooks/useCompactLayout 的 COMPACT_MEDIA_QUERY):
 * 探针扫的断点与产品用的是同一条, 改断点时这里不用跟着改 (ADR 0025)。
 */
async function readCompactMediaQuery(): Promise<string> {
  const source = await readFile(path.join(repoRoot, 'src', 'renderer', 'hooks', 'useCompactLayout.ts'), 'utf8')
  const query = /export const COMPACT_MEDIA_QUERY = '([^']+)'/.exec(source)?.[1]
  assert.ok(query, `${marker}: COMPACT_MEDIA_QUERY not found in src/renderer/hooks/useCompactLayout.ts`)
  return query
}

/** 在页面里量当前这一屏:横向溢出、内容区占比、输入框字号、外壳形态。 */
const COMPACT_MEASURE = `(() => {
  const root = document.documentElement;
  const innerWidth = window.innerWidth;
  const shell = document.querySelector('[data-testid="compact-shell"]');
  const main = shell ? shell.querySelector(':scope > [data-testid="compact-content"]') : null;
  const mainRect = main ? main.getBoundingClientRect() : null;
  const clip = /(auto|scroll|hidden|clip)/;
  // 超出视口的元素如果是被某个横向滚动容器裁掉的 (宽表格), 不算溢出
  const clippedByScroller = (element) => {
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (clip.test(style.overflowX) || clip.test(style.overflow)) {
        const rect = node.getBoundingClientRect();
        if (rect.right <= innerWidth + 1 && rect.left >= -1) return true;
      }
    }
    return false;
  };
  const describe = (element) => ({ tag: element.tagName.toLowerCase(), className: String(element.className).slice(0, 160), left: Math.round(element.getBoundingClientRect().left), right: Math.round(element.getBoundingClientRect().right), width: Math.round(element.getBoundingClientRect().width) });
  const offenders = [];
  let wide = 0;
  for (const element of document.querySelectorAll('body *')) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.right <= innerWidth + 1 && rect.left >= -1) continue;
    wide += 1;
    if (!clippedByScroller(element)) offenders.push(describe(element));
  }
  const smallInputs = [];
  for (const element of document.querySelectorAll('input, select, textarea')) {
    const type = String(element.type || '').toLowerCase();
    if (['checkbox', 'radio', 'range', 'color', 'file', 'hidden', 'button', 'submit', 'reset'].includes(type)) continue;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (rect.width <= 0 || rect.height <= 0 || style.visibility === 'hidden' || style.display === 'none') continue;
    const size = parseFloat(style.fontSize);
    if (size < 15.9) smallInputs.push({ ...describe(element), type, fontSize: size });
  }
  const box = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), height: Math.round(rect.height) };
  };
  // 页面根节点的高度链: 页面要撑满内容区 (输入框贴底、列表自己滚动都靠它)。
  // 内容区就是页面出口那层 <main> (紧凑布局下带 compact-content 标记), 两种布局共用同一个元素 (ADR 0025)。
  const page = main ? main.querySelector(':scope > .page-enter > *') : null;
  const pageRect = page ? page.getBoundingClientRect() : null;
  const heightChain = [];
  for (let node = page; node && node !== shell && heightChain.length < 8; node = node.parentElement) {
    const style = getComputedStyle(node);
    heightChain.push({ tag: node.tagName.toLowerCase(), className: String(node.className).slice(0, 60), height: Math.round(node.getBoundingClientRect().height), cssHeight: style.height, display: style.display });
  }
  return {
    route: location.hash,
    viewportMarker: root.dataset.viewport ?? null,
    shell: Boolean(shell),
    tabbar: Boolean(document.querySelector('[data-testid="compact-tabbar"]')),
    // 桌面外壳的侧边栏 (紧凑布局下必须不存在)
    desktopSidebar: Boolean(document.querySelector('aside nav a[href="#/chat"]')),
    contentRatio: mainRect ? Number((mainRect.width / innerWidth).toFixed(3)) : 0,
    contentHeightRatio: mainRect && pageRect ? Number((pageRect.height / mainRect.height).toFixed(3)) : 0,
    mainHeight: mainRect ? Math.round(mainRect.height) : 0,
    heightChain,
    contentWidth: mainRect ? Math.round(mainRect.width) : 0,
    documentOverflow: Math.max(0, root.scrollWidth - root.clientWidth, document.body.scrollWidth - root.clientWidth),
    wideElements: wide,
    offenders: offenders.slice(0, 8),
    smallInputs: smallInputs.slice(0, 8),
    topbar: box(document.querySelector('[data-testid="compact-topbar"]')),
    tabbarBox: box(document.querySelector('[data-testid="compact-tabbar"]')),
    dialog: box(document.querySelector('[data-testid="compact-shell"] [role="dialog"]')),
    title: (document.querySelector('[data-testid="compact-topbar"] h1') || {}).textContent ?? null,
  };
})()`

/**
 * 紧凑布局逐页扫描 (ADR 0015): 手机与平板竖屏尺寸下把每个路由走一遍, 每一屏硬断言 ——
 *   ① 没有横向溢出 (被横向滚动容器裁掉的不算)
 *   ② 内容区宽度 ≥ 视口的 90% (只查「文档不溢出」的话, 侧栏把内容挤没了也能过)
 *   ③ 可见的输入控件字号 ≥ 16px (iOS 上小于 16px 一聚焦就放大整页)
 *   ④ 走的是紧凑外壳: 底部标签栏在、桌面侧边栏不在、<html> 带标记
 *   ⑤ 页面根节点正好撑满内容区的高度 —— h-full 的链条在外壳里断掉的话, 页面根节点的高度会退化成
 *      「内容有多高就多高」: 内容短的贴底输入框悬空, 内容长的被外壳裁掉又滚不动
 *      (光看「不横向溢出」发现不了)
 * 再点开几个抽屉 / 详情, 断言它们铺在该铺的地方 (页面里的抽屉盖不到顶栏与标签栏)。
 * EA_PROBE_SHOTS=1 时每一屏截图到 tmp/mobile-shots/, 供人眼核对。
 */
/**
 * 紧凑布局扫描走查批改页子状态用的虚构任务 (ADR 0024): 待复核的考试卷, 一份已批、一份未归组 (带卷面识别留痕)。
 * 姓名、分数都是占位, 不是真实数据。
 */
const PROBE_GRADING_TASK_ID = 'grading-probe-compact'
/** 1×1 像素的 PNG: 复核台要读到一张真图才排得出卷面那一块 */
const PROBE_PAPER_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

/** 逐路由扫描先看批改页的空列表; 走子状态之前才把虚构任务列出来 */
let probeGradingListed = false

function probeGradingTask(): Record<string, unknown> {
  const paperFile = { name: 'p-1.png', storedName: 'p-1.png', mime: 'image/png', bytes: PROBE_PAPER_PNG.length }
  return {
    id: PROBE_GRADING_TASK_ID,
    name: 'probe compact review',
    semester: '2026-2027-1',
    status: 'review',
    gradingMode: 'normal',
    gradingStrategy: 'standard',
    kind: 'exam',
    rubric: [
      { id: 'q-1', title: 'Q1', fullMark: 10, order: 1, type: 'objective', referenceAnswer: 'A' },
      {
        id: 'q-2',
        title: 'Q2',
        fullMark: 10,
        order: 2,
        type: 'subjective',
        referenceAnswer: 'steps',
        presetMarks: [{ points: -3, note: 'formula' }, { points: -2, note: 'calc' }],
      },
    ],
    papers: [
      {
        id: 'p-1',
        studentName: 'probe-student-a',
        files: [paperFile],
        uploadedAt: '2026-12-10T00:00:00.000Z',
        status: 'graded',
        ai: {
          questions: [{ questionId: 'q-1', score: 10 }, { questionId: 'q-2', score: 7, confidence: 'medium', evidence: 'evidence', deductions: [{ points: 3, reason: 'formula' }] }],
          totalScore: 17,
          model: { provider: 'probe', model: 'probe' },
          finishedAt: '2026-12-10T00:00:00.000Z',
        },
      },
      {
        id: 'p-2',
        studentName: null,
        files: [paperFile],
        uploadedAt: '2026-12-10T00:00:00.000Z',
        status: 'unassigned',
        identity: { name: 'probe-b', number: '02', candidates: ['probe-student-a'], readAt: '2026-12-10T00:00:00.000Z' },
      },
    ],
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  }
}

/**
 * 批改页的子状态 (新建抽屉之外) 要有任务数据。探针的应用不拉起整条批改链路 (模型、管线、打印窗口),
 * 也不往数据目录写东西: 只登记三个只读通道, 数据是内存里的那份虚构任务。
 * 真实的列表 / 详情另有主进程用例; 这里不登记任何写通道, 探针点不出真东西。
 */
async function registerProbeGradingReadHandlers(): Promise<void> {
  const [{ handleIpc }, IPC] = await Promise.all([
    import('../../src/main/ipc/handle'),
    import('../../src/shared/ipc-channels'),
  ])
  handleIpc(IPC.IPC_GRADING_LIST, async () => ({ success: true, data: probeGradingListed ? [probeGradingTask()] : [] }))
  handleIpc(IPC.IPC_GRADING_GET, async (_event, taskId: string) => {
    if (taskId !== PROBE_GRADING_TASK_ID) throw new Error('probe task not found')
    return { success: true, data: probeGradingTask() }
  })
  handleIpc(IPC.IPC_GRADING_READ_FILE, async (_event, taskId: string, storedName: string) => {
    if (taskId !== PROBE_GRADING_TASK_ID || storedName !== 'p-1.png') throw new Error('文件不属于该批改任务')
    return { success: true, data: { mime: 'image/png', base64: PROBE_PAPER_PNG.toString('base64') } }
  })
}

async function sweepCompactRoutes(window: BrowserWindow, shotsDir: string | undefined): Promise<Record<string, any>> {
  const webContents = window.webContents
  const failures: string[] = []
  const pages: Array<Record<string, any>> = []
  const shots: string[] = []
  // 上一张图的像素。换了一页之后拍出来和上一张一模一样, 说明窗口没出新帧、拿到的是上一屏 (见 shot 里的判断)
  let previousBitmap: Buffer | null = null
  const shot = async (name: string): Promise<void> => {
    if (!shotsDir) return
    try {
      const image = await webContents.capturePage()
      if (image.isEmpty()) {
        failures.push(`${name}: screenshot came back empty (window hidden)`)
        return
      }
      const bitmap = image.toBitmap()
      if (previousBitmap && previousBitmap.equals(bitmap)) {
        failures.push(`${name}: screenshot is pixel-identical to the previous one, so the window did not paint this screen (stale frame)`)
        return
      }
      previousBitmap = bitmap
      const file = path.join(shotsDir, `${name}.png`)
      await writeFile(file, image.toPNG())
      shots.push(file)
    } catch (error) {
      failures.push(`${name}: screenshot failed: ${String((error as Error)?.message || error)}`)
    }
  }
  const judge = (name: string, measured: Record<string, any>): void => {
    // 高度链只在出问题时才看, 不塞进结果
    const { heightChain, ...rest } = measured
    pages.push({ name, ...rest })
    if (measured.viewportMarker !== 'compact') failures.push(`${name}: <html data-viewport> is ${measured.viewportMarker}`)
    if (!measured.shell || !measured.tabbar) failures.push(`${name}: compact shell / tab bar missing`)
    if (measured.desktopSidebar) failures.push(`${name}: desktop sidebar rendered in compact layout`)
    if (measured.documentOverflow > 0) failures.push(`${name}: document scrolls horizontally by ${measured.documentOverflow}px`)
    if (measured.offenders.length > 0) failures.push(`${name}: elements outside the viewport: ${JSON.stringify(measured.offenders)}`)
    if (measured.contentHeightRatio < 0.97) failures.push(`${name}: page fills only ${(measured.contentHeightRatio * 100).toFixed(0)}% of the content area height (${measured.mainHeight}px): ${JSON.stringify(heightChain)}`)
    // 比内容区还高同样不行: 页面根节点长得比内容区高, 它自己的滚动永远不会触发, 超出的部分被外壳裁掉、够不着
    if (measured.contentHeightRatio > 1.03) failures.push(`${name}: page root is taller than the content area (${(measured.contentHeightRatio * 100).toFixed(0)}%), so its own scrolling never engages and the shell clips the bottom: ${JSON.stringify(heightChain)}`)
    if (measured.contentRatio < 0.9) failures.push(`${name}: content area is only ${(measured.contentRatio * 100).toFixed(0)}% of the viewport (${measured.contentWidth}px)`)
    if (measured.smallInputs.length > 0) failures.push(`${name}: inputs smaller than 16px: ${JSON.stringify(measured.smallInputs)}`)
  }
  const measure = () => webContents.executeJavaScript(COMPACT_MEASURE) as Promise<Record<string, any>>
  // 探针环境里有几条渠道没接, 每个页面都会弹「未知错误」; toast 是盖在页头上面的,
  // 量版面、拍图之前先关掉, 否则截图里看不到页头 (标题与操作按钮换行换得对不对)
  const dismissToasts = () => webContents.executeJavaScript(`document.querySelectorAll('.toast-close').forEach((button) => button.click())`)
  const click = (selector: string) => webContents.executeJavaScript(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.click();
    return true;
  })()`) as Promise<boolean>
  const within = (inner: Record<string, any> | null, outer: Record<string, any> | null): boolean =>
    Boolean(inner && outer && inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1)

  // 关掉入场动画再量:toast 是从右侧 20px 外滑进来的, 量在动画开头就会把它当成溢出;
  // 隐藏窗口里动画还可能一直停在第一帧。这里量的是静止之后的版面。
  await webContents.executeJavaScript(`(() => {
    if (document.getElementById('ea-compact-sweep-no-anim')) return;
    const style = document.createElement('style');
    style.id = 'ea-compact-sweep-no-anim';
    // toast 单独关掉动画: 隐藏窗口里动画可能一直停在第一帧, 时长缩到 0.01ms 也照样停在「从右侧 20px 外滑入」的那一帧
    style.textContent = '*, *::before, *::after { animation-duration: 0.01ms !important; animation-delay: 0ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; } .toast { animation: none !important; }';
    document.head.append(style);
  })()`)

  for (const [width, height] of COMPACT_VIEWPORTS) {
    window.setContentSize(width, height)
    await sleep(350)
    for (const route of COMPACT_ROUTES) {
      await webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(`#${route}`)}`)
      // 入场动画 200ms + 首屏数据;页面在隐藏窗口里计时器会被压慢,等得宽一点
      await sleep(900)
      await dismissToasts()
      await sleep(150)
      const measured = await measure()
      const name = `${route}@${width}x${height}`
      if (measured.route !== `#${route}`) failures.push(`${name}: router did not land on the route (at ${measured.route})`)
      judge(name, measured)
      await shot(`${route.slice(1)}-${width}x${height}`)
    }

    // 抽屉与详情铺在该铺的地方
    const label = `${width}x${height}`
    await webContents.executeJavaScript(`window.location.hash = "#/chat"`)
    await sleep(700)
    if (!(await click('[data-testid="compact-more"]'))) {
      failures.push(`more sheet@${label}: trigger missing`)
    } else {
      await sleep(400)
      const more = await measure()
      // 外壳里的「更多」铺满整屏 (顶栏与标签栏之上)
      if (!(more.dialog && more.topbar && more.tabbarBox && within(more.topbar, more.dialog) && within(more.tabbarBox, more.dialog))) {
        failures.push(`more sheet@${label}: sheet must cover the whole shell: ${JSON.stringify({ dialog: more.dialog, topbar: more.topbar, tabbar: more.tabbarBox })}`)
      }
      await shot(`more-${label}`)
      await click('[data-testid="compact-more-sheet"] [data-testid="sheet-back"]')
    }
    await sleep(300)
    if (!(await click('[data-testid="chat-compact-sessions"]'))) {
      failures.push(`chat sessions sheet@${label}: trigger missing`)
    } else {
      await sleep(400)
      const sessions = await measure()
      // 页面里的抽屉不多不少正好铺满顶栏与标签栏之间的内容区 (盖不到顶栏标签栏, 也不许只占半截)
      if (!(sessions.dialog && sessions.topbar && sessions.tabbarBox && Math.abs(sessions.dialog.top - sessions.topbar.bottom) <= 1 && Math.abs(sessions.dialog.bottom - sessions.tabbarBox.top) <= 1 && sessions.dialog.width >= width - 1)) {
        failures.push(`chat sessions sheet@${label}: sheet must fill the content area between top bar and tab bar: ${JSON.stringify({ dialog: sessions.dialog, topbar: sessions.topbar, tabbar: sessions.tabbarBox })}`)
      }
      await shot(`chat-sessions-${label}`)
      await click('[data-testid="chat-sessions-sheet"] [data-testid="sheet-back"]')
    }
    await webContents.executeJavaScript(`window.location.hash = "#/students"`)
    await sleep(900)
    if (await click('[data-testid="student-card"]')) {
      await sleep(600)
      const profile = await measure()
      judge(`student profile@${label}`, profile)
      if (!(await click('[data-testid="page-back"]'))) failures.push(`student profile@${label}: back button missing`)
      await sleep(400)
    }

    // 批改页的子状态 (ADR 0024): 新建抽屉 / 任务详情 / 「更多操作」展开 / 复核台 / 只看卷面
    probeGradingListed = true
    await webContents.executeJavaScript(`window.location.hash = "#/grading"`)
    await sleep(900)
    await dismissToasts()
    if (!(await click('[data-testid="grading-create-open"]'))) {
      failures.push(`grading create sheet@${label}: trigger missing`)
    } else {
      await sleep(500)
      const createSheet = await measure()
      judge(`grading create sheet@${label}`, createSheet)
      // 新建抽屉与页面里的其他抽屉一样: 铺满顶栏与标签栏之间的内容区
      if (!(createSheet.dialog && createSheet.topbar && createSheet.tabbarBox && Math.abs(createSheet.dialog.top - createSheet.topbar.bottom) <= 1 && Math.abs(createSheet.dialog.bottom - createSheet.tabbarBox.top) <= 1)) {
        failures.push(`grading create sheet@${label}: sheet must fill the content area between top bar and tab bar: ${JSON.stringify({ dialog: createSheet.dialog, topbar: createSheet.topbar, tabbarBox: createSheet.tabbarBox })})`)
      }
      await shot(`grading-create-${label}`)
      await click('[data-testid="grading-create-sheet"] [data-testid="sheet-back"]')
      await sleep(300)
    }
    if (!(await click('[data-testid="grading-task-list"] li button'))) {
      failures.push(`grading detail@${label}: no task to open (probe task not listed?)`)
    } else {
      await sleep(900)
      const detail = await measure()
      judge(`grading detail@${label}`, detail)
      // 选了任务就不出页头: 页面里只剩外壳顶栏那一个 h1 (不看文案, 哪种语言都成立)
      const pageHeadings = (await webContents.executeJavaScript(`document.querySelectorAll('h1').length`)) as number
      if (pageHeadings !== 1) failures.push(`grading detail@${label}: the page header must give way to the task detail (found ${pageHeadings} h1, expected just the shell title)`)
      await shot(`grading-detail-${label}`)
      if (!(await click('[data-testid="grading-detail-more-toggle"]'))) {
        failures.push(`grading more actions@${label}: toggle missing`)
      } else {
        await sleep(400)
        judge(`grading detail (more actions)@${label}`, await measure())
        await shot(`grading-detail-more-${label}`)
      }
      if (!(await click('[data-testid="grading-review-open"]'))) {
        failures.push(`grading review@${label}: open button missing`)
      } else {
        await sleep(900)
        const review = await measure()
        judge(`grading review@${label}`, review)
        // 底栏固定在底部: 贴着标签栏上沿, 不跟着逐题给分滚走
        const bottomBar = (await webContents.executeJavaScript(`(() => { const element = document.querySelector('[data-testid="review-bottom-bar"]'); if (!element) return null; const rect = element.getBoundingClientRect(); return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) }; })()`)) as { top: number; bottom: number } | null
        if (!bottomBar || !review.tabbarBox || Math.abs(bottomBar.bottom - review.tabbarBox.top) > 1) {
          failures.push(`grading review@${label}: bottom bar must sit right above the tab bar: ${JSON.stringify({ bottomBar, tabbarBox: review.tabbarBox })}`)
        }
        await shot(`grading-review-${label}`)
        if (!(await click('[data-testid="review-scan-expand"]'))) {
          failures.push(`grading review (paper only)@${label}: expand button missing`)
        } else {
          await sleep(400)
          judge(`grading review (paper only)@${label}`, await measure())
          await shot(`grading-review-paper-only-${label}`)
        }
      }
      await click('[data-testid="grading-detail-header"] button')
      await sleep(300)
    }
    probeGradingListed = false
  }
  return { failures, pages, shots }
}

async function probeHttpsBrowser(options: {
  rendererRoot: string
  rootDir: string
  legacyToken: string
  settingsChannel: string
  readFileChannel: string
}): Promise<Record<string, any>> {
  const [{ startWebUiGateway }, { ensureWebUiTls }] = await Promise.all([
    import('../../src/main/services/webui/gateway'),
    import('../../src/main/services/webui/tls'),
  ])
  const token = randomBytes(32).toString('base64url')
  const tokenCookieName = 'ea_probe_https_k'
  const clientCookieName = 'ea_probe_https_cid'
  const uploadsDir = path.join(options.rootDir, 'https-uploads')
  const tls = await ensureWebUiTls(path.join(options.rootDir, 'https-tls'))
  const certificate = new X509Certificate(tls.cert)
  assert.ok(certificate.checkIP('127.0.0.1'), 'probe certificate must cover the loopback IP')
  assert.equal(certificate.fingerprint256.replace(/:/g, '').toLowerCase(), tls.fingerprintSha256)
  const gateway = await startWebUiGateway({
    port: 0,
    token,
    protocol: 'https',
    bind: 'loopback',
    ipv6: false,
    tls,
    rendererRoot: options.rendererRoot,
    uploadsDir,
    tokenCookieName,
    clientCookieName,
    bootstrapOnlyToken: true,
    surface: 'remote-web',
  })
  const origin = `https://127.0.0.1:${gateway.port}`
  const expectedWsUrl = `wss://127.0.0.1:${gateway.port}/ws`
  const hostnameMismatchUrl = `https://localhost:${gateway.port}/`
  // A separate in-memory partition prevents the default/HTTP probe session from
  // inheriting this verifier or its cookies. The default verifier stays intact.
  const browserSession = session.fromPartition(`ea-https-probe-${randomBytes(8).toString('hex')}`)
  let browserWindow: BrowserWindow | undefined
  const requests: Array<{ url: string; status?: number; type?: string }> = []
  const redirects: Array<{ status?: number; to: string }> = []
  const cookieNames: string[] = []
  const certificateChecks: Array<{ hostname: string; fingerprint: string; errorCode: number; verificationResult: string; accepted: boolean }> = []
  const browserErrors: string[] = []
  const httpClientIds: string[] = []
  const certFingerprint = (value: string) => value.replace(/:/g, '').toLowerCase()

  try {
    browserSession.setCertificateVerifyProc((request, callback) => {
      const fingerprint = request.certificate?.data
        ? new X509Certificate(request.certificate.data).fingerprint256.replace(/:/g, '').toLowerCase()
        : certFingerprint(request.certificate?.fingerprint || '')
      // Only override Chromium's self-signed-authority rejection for this exact
      // leaf certificate at this exact loopback gateway. Hostname mismatches,
      // expiry, replacement certificates and all other errors remain rejected.
      const accepted = request.hostname === '127.0.0.1'
        && fingerprint === tls.fingerprintSha256
        && request.errorCode === -202
        && request.verificationResult === 'net::ERR_CERT_AUTHORITY_INVALID'
      certificateChecks.push({
        hostname: request.hostname,
        fingerprint,
        errorCode: request.errorCode,
        verificationResult: request.verificationResult,
        accepted,
      })
      callback(accepted ? 0 : -2)
      console.error(`${marker}: certificate check ${JSON.stringify({ hostname: request.hostname, fingerprint, errorCode: request.errorCode, verificationResult: request.verificationResult, accepted })}`)
    })

    browserWindow = new BrowserWindow({
      width: 390,
      height: 844,
      show: false,
      webPreferences: {
        preload: undefined,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        session: browserSession,
        // 这个窗口平时不显示、截图时摆在屏幕外: 不关掉后台节流的话, 页面里的计时器和动画会被压慢,
        // 「等 900ms 再量」量到的就不是静止之后的版面
        backgroundThrottling: false,
      },
    })
    assert.equal(browserWindow.webContents.getLastWebPreferences().preload, undefined)
    assert.equal(browserWindow.webContents.getLastWebPreferences().nodeIntegration, false)
    browserWindow.webContents.on('console-message', (event) => {
      if (isErrorLevel(event.level)) browserErrors.push(String(event.message || ''))
    })
    browserWindow.webContents.on('preload-error', (_event, _path, error) => {
      throw new Error(`${marker}: unexpected HTTPS preload error: ${error.message}`)
    })
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      requests.push({ url: details.url, type: details.resourceType })
      callback({})
    })
    browserSession.webRequest.onCompleted((details) => {
      const row = requests.find((item) => item.url === details.url && item.status === undefined)
      if (row) row.status = details.statusCode
    })
    browserSession.webRequest.onBeforeRedirect((details) => {
      redirects.push({ status: details.statusCode, to: details.redirectURL })
    })
    browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
      if (new URL(details.url).origin === origin) {
        const cookie = details.requestHeaders?.Cookie || details.requestHeaders?.cookie || ''
        cookieNames.push(...String(cookie).split(';').map((part) => part.trim().split('=')[0]).filter(Boolean))
        if (new URL(details.url).pathname === '/upload') {
          const headerClientId = details.requestHeaders?.['X-EA-Client-Id'] || details.requestHeaders?.['x-ea-client-id']
          if (headerClientId) httpClientIds.push(String(headerClientId))
        }
      }
      callback({ requestHeaders: details.requestHeaders })
    })
    browserSession.webRequest.onErrorOccurred((details) => {
      browserErrors.push(`request ${details.error}: ${details.url}`)
    })
    // Observe the production WSS handshake and hello/snapshot frames without a
    // protocol shim; the renderer still creates and uses its native WebSocket.
    browserWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return
      void browserWindow!.webContents.executeJavaScript(`(() => {
        window.__eaHttpsProbe = { sockets: [], hello: null, snapshot: null, snapshotEvents: 0 };
        const NativeWebSocket = window.WebSocket;
        window.WebSocket = class extends NativeWebSocket {
          constructor(input, protocols) {
            super(input, protocols);
            const row = { url: String(input), open: false };
            window.__eaHttpsProbe.sockets.push(row);
            this.addEventListener('open', () => { row.open = true; });
          }
          addEventListener(type, listener, options) {
            if (type === 'message' && typeof listener === 'function') {
              const observed = (event) => {
                try {
                  const frame = JSON.parse(String(event.data));
                  if (frame.type === 'hello') window.__eaHttpsProbe.hello = frame;
                  if (frame.type === 'snapshot') window.__eaHttpsProbe.snapshot = frame;
                } catch {}
                return listener.call(this, event);
              };
              return super.addEventListener(type, observed, options);
            }
            return super.addEventListener(type, listener, options);
          }
        };
        const nativeDispatch = window.dispatchEvent.bind(window);
        window.dispatchEvent = (event) => {
          if (event && event.type === 'ea:host-snapshot') window.__eaHttpsProbe.snapshotEvents += 1;
          return nativeDispatch(event);
        };
      })()`).catch(() => {})
    })

    await browserWindow.loadURL(`${origin}/bootstrap?k=${encodeURIComponent(token)}`)
    await withTimeout((async () => {
      const deadline = Date.now() + 30_000
      while (Date.now() < deadline) {
        if (browserWindow?.isDestroyed()) throw new Error(`${marker}: HTTPS window destroyed during boot`)
        const ready = await browserWindow!.webContents.executeJavaScript(`(() => {
          const root = document.getElementById('root');
          const probe = window.__eaHttpsProbe;
          return Boolean(root && root.childElementCount > 0
            && !root.textContent.includes('无法连上本机 WebUI')
            && probe?.hello && probe?.snapshot);
        })()`).catch(() => false)
        if (ready) return
        await sleep(100)
      }
      throw new Error(`${marker}: HTTPS renderer never became ready; first renderer errors: ${browserErrors.slice(0, 3).join(' | ')}`)
    })(), 'HTTPS renderer root ready')

    const globals = await browserWindow.webContents.executeJavaScript(`({
      href: location.href,
      protocol: location.protocol,
      apiPresent: 'api' in window,
      requirePresent: typeof require !== 'undefined',
      processPresent: typeof process !== 'undefined',
      BufferPresent: typeof Buffer !== 'undefined',
      electronPresent: 'electron' in window || typeof require === 'function',
      clientId: sessionStorage.getItem('ea-webui-client-id'),
      resources: performance.getEntriesByType('resource').map((entry) => entry.name),
      ...window.__eaHttpsProbe,
    })`)
    for (const key of ['apiPresent', 'requirePresent', 'processPresent', 'BufferPresent', 'electronPresent'] as const) {
      assert.equal(globals[key], false, `HTTPS renderer exposed ${key}`)
    }
    assert.equal(globals.protocol, 'https:')
    const finalLocation = new URL(globals.href)
    assert.equal(finalLocation.origin, origin)
    assert.equal(finalLocation.pathname, '/')
    assert.equal(finalLocation.search, '', 'HTTPS bootstrap token must not remain in final location')
    assert.equal(finalLocation.username, '')
    assert.equal(finalLocation.password, '')
    assert.ok(globals.clientId)
    assert.ok(globals.sockets.some((socket: any) => socket.url === expectedWsUrl && socket.open), 'renderer WSS must be same-origin and open')
    assert.equal(globals.hello.type, 'hello')
    assert.equal(globals.snapshot.type, 'snapshot')
    assert.equal(typeof globals.hello.generation, 'number')
    assert.equal(typeof globals.snapshot.generation, 'number')
    assert.ok(globals.snapshotEvents > 0, 'HTTPS renderer must dispatch ea:host-snapshot')

    // Exercise the same-origin HTTPS data plane from the real renderer: an RPC
    // over WSS and the HTTP upload API, including the independently named cookies.
    const business = await browserWindow.webContents.executeJavaScript(`(async () => {
      const clientId = sessionStorage.getItem('ea-webui-client-id');
      const socket = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws');
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', () => reject(new Error('HTTPS probe websocket failed')), { once: true });
      });
      let seq = 0;
      const pending = new Map();
      socket.addEventListener('message', (event) => {
        const frame = JSON.parse(event.data);
        if (frame.id && pending.has(frame.id)) {
          const item = pending.get(frame.id);
          pending.delete(frame.id);
          if (frame.type === 'error') item.reject(new Error(frame.message));
          else item.resolve(frame.data);
        }
      });
      const invoke = (channel, ...args) => new Promise((resolve, reject) => {
        const id = 'https-' + (++seq);
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, type: 'invoke', channel, clientId, args }));
      });
      const settings = await invoke(${JSON.stringify(options.settingsChannel)});
      const uploadResponse = await fetch('/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'X-File-Name': 'https-probe.txt', 'X-EA-Client-Id': clientId },
        body: 'HTTPS mobile probe upload',
      });
      const upload = await uploadResponse.json();
      let uploadedFile;
      try {
        uploadedFile = await invoke(${JSON.stringify(options.readFileChannel)}, upload.fileId);
      } catch (error) {
        uploadedFile = { success: false, error: String(error && error.message || error) };
      }
      socket.close();
      return {
        socketUrl: socket.url,
        wsInvokeClientId: clientId,
        settingsIsObject: Boolean(settings && typeof settings === 'object' && !Array.isArray(settings)),
        uploadStatus: uploadResponse.status,
        uploadUrl: uploadResponse.url,
        upload,
        uploadedFile,
      };
    })()`)
    assert.equal(business.settingsIsObject, true)
    assert.equal(business.uploadStatus, 200)
    assert.equal(business.upload.success, true)
    assert.equal(new URL(business.uploadUrl).origin, origin)

    const cookies = await browserSession.cookies.get({ url: origin })
    const tokenCookie = cookies.find((cookie) => cookie.name === tokenCookieName)
    const clientCookie = cookies.find((cookie) => cookie.name === clientCookieName)
    assert.ok(tokenCookie, 'HTTPS token cookie must be present')
    assert.equal(tokenCookie.secure, true)
    assert.equal(tokenCookie.httpOnly, true)
    assert.equal(tokenCookie.sameSite, 'strict')
    assert.ok(clientCookie, 'HTTPS client cookie must be present')
    const httpCookieOwnerClientId = decodeURIComponent(clientCookie.value).split('.')[0]
    console.error(`${marker}: HTTPS upload client IDs ${JSON.stringify({ uploadOwnerClientId: httpCookieOwnerClientId, httpHeaderClientIds: httpClientIds, rendererClientId: globals.clientId, wsInvokeClientId: business.wsInvokeClientId })}`)
    assert.equal(business.uploadedFile.success, true, `HTTPS upload must be readable through the same renderer session: ${JSON.stringify({ uploadOwnerClientId: httpCookieOwnerClientId, httpHeaderClientIds: httpClientIds, rendererClientId: globals.clientId, wsInvokeClientId: business.wsInvokeClientId, readBack: business.uploadedFile })}`)
    assert.equal(business.uploadedFile.path, business.upload.fileId)
    assert.ok(!JSON.stringify(business.uploadedFile).includes(uploadsDir), 'upload read-back leaked the host uploads directory')
    assert.equal(cookies.some((cookie) => ['ea_internal_k', 'ea_internal_cid', 'ea_k', 'ea_cid'].includes(cookie.name)), false, 'HTTPS session inherited another gateway cookie')
    assert.ok(cookieNames.includes(tokenCookieName), 'same-origin API must send the HTTPS token cookie')

    // Negative controls prove the verifier is not a blanket certificate bypass
    // and the second gateway does not accept the first gateway's launch token.
    const hostnameMismatchRejected = await browserWindow.webContents.executeJavaScript(`fetch(${JSON.stringify(hostnameMismatchUrl)}, { cache: 'no-store' })
      .then(() => false, () => true)`)
    assert.equal(hostnameMismatchRejected, true, 'hostname mismatch must remain rejected by the scoped verifier')
    const legacyTokenStatus = await browserWindow.webContents.executeJavaScript(`fetch(${JSON.stringify(`/upload?k=${encodeURIComponent(options.legacyToken)}`)}, { cache: 'no-store', credentials: 'omit' }).then((response) => response.status)`)
    assert.equal(legacyTokenStatus, 401, 'HTTPS gateway must reject the HTTP gateway token')
    assert.ok(certificateChecks.some((check) => check.accepted), 'exact HTTPS certificate must be accepted')
    assert.ok(certificateChecks.some((check) => !check.accepted && check.hostname === 'localhost'), 'certificate verifier must record the rejected hostname mismatch')

    async function measureViewport(width: number, height: number, compactQuery: string): Promise<Record<string, any>> {
      browserWindow!.setContentSize(width, height)
      // Hidden windows can throttle rAF; a short settle also covers the 200ms
      // sidebar transition while preserving the same loaded Renderer document.
      await sleep(350)
      await withTimeout(browserWindow!.webContents.executeJavaScript(`new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
      })`), `viewport settle ${width}x${height}`, 5_000)
      const size = browserWindow!.getContentSize()
      assert.deepEqual([size[0], size[1]], [width, height], `content viewport must be exactly ${width}x${height}`)
      const measured = await browserWindow!.webContents.executeJavaScript(`(() => {
        const root = document.documentElement;
        const scrolling = document.scrollingElement || root;
        const overflowPixels = Math.max(0, root.scrollWidth - root.clientWidth, scrolling.scrollWidth - scrolling.clientWidth);
        const offenders = Array.from(document.querySelectorAll('body *')).flatMap((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return [];
          if (rect.right <= innerWidth + 1 && rect.left >= -1) return [];
          return [{ tag: element.tagName.toLowerCase(), class: String(element.className).slice(0, 160), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) }];
        }).slice(0, 8);
        return {
          innerWidth, innerHeight, clientWidth: root.clientWidth, clientHeight: root.clientHeight,
          documentScrollWidth: root.scrollWidth, bodyScrollWidth: document.body.scrollWidth,
          overflowPixels, compactMedia: matchMedia(${JSON.stringify(compactQuery)}).matches,
          desktopMedia: matchMedia('(min-width: 1024px)').matches,
          compactShell: Boolean(document.querySelector('[data-testid="compact-shell"]')),
          desktopSidebar: Boolean(document.querySelector('aside nav')),
          offenders,
        };
      })()`)
      assert.equal(measured.innerWidth, width)
      assert.equal(measured.innerHeight, height)
      return measured
    }

    // 紧凑布局的判据与产品用的是同一条: 探针按它算出断点两侧的宽度, 不在这里另写一个数
    const compactQuery = await readCompactMediaQuery()
    // 形如 (max-width: 1023px): 取出那个数, 断点两侧的宽度按它算
    const compactMaxWidth = Number(/(\d+)px\)$/.exec(compactQuery)?.[1])
    // 平板竖屏 (768–1023) 必须落在紧凑布局里: 以前断点是 767px, iPad 竖屏拿到的是被侧边栏挤压的桌面布局 (ADR 0025)
    assert.ok(Number.isInteger(compactMaxWidth) && compactMaxWidth >= 1023, `${marker}: compact breakpoint ${compactQuery} does not cover tablet portrait widths (768-1023px)`)

    const mobile = await measureViewport(390, 844, compactQuery)
    assert.equal(mobile.compactMedia, true, '390px viewport must match the compact CSS breakpoint')
    assert.equal(mobile.compactShell, true, '390px viewport must use the compact shell')
    const desktop = await measureViewport(1280, 800, compactQuery)
    assert.equal(desktop.desktopMedia, true, '1280px viewport must match the desktop CSS breakpoint')
    assert.equal(desktop.compactShell, false, '1280px viewport must not use the compact shell')
    assert.equal(desktop.desktopSidebar, true, '1280px viewport must render the desktop sidebar')
    if (mobile.overflowPixels > 0 || desktop.overflowPixels > 0) {
      throw new Error(`${marker}: renderer horizontal overflow detected: ${JSON.stringify({ mobile, desktop })}`)
    }

    // 断点两侧 (ADR 0025): 判据写到多宽, 多宽就还是紧凑外壳; 再宽一像素 —— 正是桌面窗口的最小宽度 —— 是桌面外壳。
    const tabletPortrait = await measureViewport(compactMaxWidth, 800, compactQuery)
    assert.equal(tabletPortrait.compactMedia, true, `${compactMaxWidth}px viewport must match the compact CSS breakpoint`)
    assert.equal(tabletPortrait.compactShell, true, `${compactMaxWidth}px viewport (widest tablet portrait) must use the compact shell`)
    assert.equal(tabletPortrait.desktopSidebar, false, `${compactMaxWidth}px viewport must not render the desktop sidebar`)
    if (tabletPortrait.overflowPixels > 0) {
      throw new Error(`${marker}: renderer horizontal overflow detected at ${compactMaxWidth}px: ${JSON.stringify(tabletPortrait)}`)
    }
    const narrowestDesktop = await measureViewport(compactMaxWidth + 1, 800, compactQuery)
    assert.equal(narrowestDesktop.compactMedia, false, `${compactMaxWidth + 1}px viewport must not match the compact CSS breakpoint`)
    assert.equal(narrowestDesktop.compactShell, false, `${compactMaxWidth + 1}px viewport (desktop window minimum width) must not use the compact shell`)
    assert.equal(narrowestDesktop.desktopSidebar, true, `${compactMaxWidth + 1}px viewport must render the desktop sidebar`)

    // 手机与平板竖屏尺寸逐页扫描 (ADR 0015)。截图是给人眼核对用的, 只在 EA_PROBE_SHOTS=1 时开:
    // 隐藏窗口画不出东西, 那就把窗口挪到屏幕外显示出来。
    const shotsRequested = process.env.EA_PROBE_SHOTS === '1'
    const shotsDir = shotsRequested ? path.join(process.cwd(), 'tmp', 'mobile-shots') : undefined
    if (shotsDir) await mkdir(shotsDir, { recursive: true })
    if (shotsRequested && !browserWindow.isDestroyed()) {
      browserWindow.setPosition(-32000, -32000)
      browserWindow.showInactive()
    }
    let compact: Record<string, any>
    try {
      compact = await withTimeout(sweepCompactRoutes(browserWindow, shotsDir), 'compact layout sweep', 360_000)
    } finally {
      if (shotsRequested && !browserWindow.isDestroyed()) browserWindow.hide()
    }
    if (compact.failures.length > 0) {
      throw new Error(`${marker}: compact layout sweep failed: ${JSON.stringify({ failures: compact.failures, pages: compact.pages.map((page: Record<string, any>) => ({ name: page.name, content: page.contentRatio, height: page.contentHeightRatio, wide: page.wideElements })) }, null, 1)}`)
    }

    assert.ok(redirects.some((item) => item.status === 303 && item.to === `${origin}/`), 'HTTPS bootstrap must 303 to the clean root')
    assert.ok(requests.some((item) => item.url === `${origin}/` && item.status === 200), 'HTTPS document must return 200')
    assert.ok(requests.some((item) => item.url.startsWith(`${origin}/assets/`) && item.status === 200), 'HTTPS production assets must return 200')
    const observedUrls = [...new Set([...requests.map((item) => item.url), ...globals.sockets.map((socket: any) => socket.url), business.socketUrl])]
    for (const url of observedUrls) {
      if (url.startsWith('data:') || url === hostnameMismatchUrl) continue
      const parsed = new URL(url)
      assert.ok(parsed.origin === origin || parsed.origin === origin.replace('https:', 'wss:'), `HTTPS browser request left its origin: ${url}`)
    }

    return {
      https: 'PASS',
      mobile: 'PASS',
      desktop: 'PASS',
      noApi: 'PASS',
      noToken: 'PASS',
      noOverflow: 'PASS',
      origin,
      page: { url: globals.href, protocol: globals.protocol, apiPresent: false, electronGlobalsPresent: false, tokenInLocation: false },
      sameOrigin: {
        documentStatus: 200,
        bootstrapRedirect: 303,
        assetCount: globals.resources.filter((url: string) => url.startsWith(`${origin}/assets/`)).length,
        api: { uploadStatus: business.uploadStatus, uploadUrl: business.uploadUrl, fileId: business.upload.fileId, readBack: { status: 'PASS', pathIsOpaqueFileId: true, hostPathDisclosed: false } },
        ws: { url: expectedWsUrl, handshake: 101, helloGeneration: globals.hello.generation, snapshotGeneration: globals.snapshot.generation, snapshotEventReceived: true, settingsRead: true },
      },
      isolation: {
        sessionScopedCertificateTrust: true,
        defaultCertificateVerificationDisabled: false,
        hostnameMismatchRejected: true,
        legacyTokenStatus,
        tokenCookie: { name: tokenCookieName, secure: true, httpOnly: true, sameSite: tokenCookie.sameSite },
        clientCookie: { name: clientCookieName },
        cookieNames: [...new Set(cookieNames)].sort(),
        uploadsDir,
        clientIds: { uploadOwnerClientId: httpCookieOwnerClientId, httpHeaderClientIds: httpClientIds, rendererClientId: globals.clientId, wsInvokeClientId: business.wsInvokeClientId },
      },
      certificate: {
        sha256: tls.fingerprintSha256,
        exactLeafOnly: true,
        checks: certificateChecks,
      },
      viewports: {
        mobile: { width: 390, height: 844, overflowPixels: mobile.overflowPixels },
        desktop: { width: 1280, height: 800, overflowPixels: desktop.overflowPixels },
        // 断点两侧 (ADR 0025): 最宽的平板竖屏是紧凑外壳, 再宽一像素是桌面外壳
        tabletPortrait: { width: compactMaxWidth, height: 800, compactQuery, shell: tabletPortrait.compactShell ? 'compact' : 'other', overflowPixels: tabletPortrait.overflowPixels },
        narrowestDesktop: { width: compactMaxWidth + 1, height: 800, shell: narrowestDesktop.desktopSidebar ? 'desktop' : 'other' },
      },
      compact: {
        status: 'PASS',
        viewports: COMPACT_VIEWPORTS.map((pair) => [...pair]),
        routes: [...COMPACT_ROUTES],
        pages: compact.pages.map((page: Record<string, any>) => ({ name: page.name, title: page.title, contentRatio: page.contentRatio, contentHeightRatio: page.contentHeightRatio, clippedWideElements: page.wideElements })),
        screenshots: compact.shots.length,
      },
      port: gateway.port,
      portClosed: true,
      windowDestroyed: true,
      rendererErrors: browserErrors,
      observedUrls: observedUrls.map((url) => {
        try {
          const parsed = new URL(url)
          if (parsed.searchParams.has('k')) parsed.searchParams.set('k', '<redacted>')
          return parsed.href
        } catch {
          return url
        }
      }),
    }
  } finally {
    await rm(uploadsDir, { recursive: true, force: true }).catch(() => {})
    try { if (browserWindow && !browserWindow.isDestroyed()) browserWindow.destroy() } catch {}
    browserSession.setCertificateVerifyProc(null)
    await gateway.close().catch(() => {})
    await assertPortClosed(gateway.port)
  }
}

/**
 * 观测钩子的源码（只在主窗口的主框架里生效）：记下建过的 WebSocket、收到的 hello / snapshot 帧、
 * 派发过的 ea:host-snapshot。不替换生产行为，也不装任何协议替身。
 * via 是装它的途径，写进 window 里，结果那一行看得到走的是哪条路。
 */
function helloObserverSource(via: 'new-document' | 'did-start-navigation'): string {
  return `(() => {
  if (window.top !== window) return;
  window.__eaProbeHelloObserver = { via: ${JSON.stringify(via)}, readyState: document.readyState, at: Math.round(performance.now()) };
  window.__eaProbeSockets = [];
  window.__eaProbeHelloSnapshot = { frames: [], snapshotEvents: [] };
  const NativeDispatchEvent = window.dispatchEvent.bind(window);
  window.dispatchEvent = (event) => {
    if (event && event.type === 'ea:host-snapshot') {
      window.__eaProbeHelloSnapshot.snapshotEvents.push(event.detail);
    }
    return NativeDispatchEvent(event);
  };
  const NativeWebSocket = window.WebSocket;
  window.WebSocket = class extends NativeWebSocket {
    constructor(input, protocols) {
      super(input, protocols);
      const row = { url: String(input), open: false };
      window.__eaProbeSockets.push(row);
      this.addEventListener('open', () => { row.open = true; });
    }
    addEventListener(type, listener, options) {
      if (type === 'message' && typeof listener === 'function') {
        const observed = (event) => {
          try {
            const frame = JSON.parse(String(event.data));
            if (frame.type === 'hello' || frame.type === 'snapshot') {
              window.__eaProbeHelloSnapshot.frames.push({
                type: frame.type,
                generation: frame.generation,
                capabilities: frame.capabilities,
                serverTime: frame.serverTime,
              });
            }
          } catch {}
          return listener.call(this, event);
        };
        return super.addEventListener(type, observed, options);
      }
      return super.addEventListener(type, listener, options);
    }
  };
})()`
}

/**
 * 在任何页面脚本之前把观测钩子装好。
 *
 * 以前是在 did-start-navigation 里用 executeJavaScript 注入——它和页面脚本有先后竞态：机器慢的时候
 * 应用先 `new WebSocket`、先挂上 message 监听，钩子后到，hello 帧就没被记下来；
 * 「renderer WebSocket listener must receive hello」在 CI 的 ubuntu 上红过四次，每次都得重跑。
 * 现在走调试协议的 Page.addScriptToEvaluateOnNewDocument（每个新文档创建时、在加载该文档的脚本之前求值）。
 * 调试协议挂不上时退回老办法，结果那一行会写明走的是哪条路。
 */
async function installHelloObserver(target: BrowserWindow): Promise<void> {
  try {
    // 窗口刚建好时还没有可调试的页面目标（渲染进程要等第一次导航才起，直接发命令报 target closed）：
    // 先落一个空白页把目标建出来。about:blank 不是网络请求，不进观测到的请求列表。
    await target.loadURL('about:blank')
    const debug = target.webContents.debugger
    if (!debug.isAttached()) debug.attach('1.3')
    await debug.sendCommand('Page.enable')
    await debug.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: helloObserverSource('new-document') })
  } catch (error) {
    // 半挂着的调试器会把后面的加载拖住：先卸掉再退回老办法
    if (target.webContents.debugger.isAttached()) target.webContents.debugger.detach()
    console.log(`[webui-boot-probe] hello observer: debug protocol unavailable (${String(error)}), falling back to did-start-navigation`)
    target.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return
      void target.webContents.executeJavaScript(helloObserverSource('did-start-navigation')).catch(() => {})
    })
  }
}

async function run(): Promise<Record<string, unknown>> {
  // Dynamic imports ensure ipcMain is instrumented before production registration.
  const [
    { InternalHostService },
    { registerSettingsHandlers },
    { registerAgentHandlers },
    { registerWorkspaceHandlers },
    { registerBackupHandlers },
    { registerSysHandlers },
    { registerDshImHandlers, stopDshImHost },
    { agentService: agents },
    { settingsService },
    { keystoreService },
    { fanoutWebUi },
    { resolveAppDataDir },
    { IPC_SETTINGS_GET, IPC_AGENT_LIST, IPC_AGENT_STATUS_UPDATE, IPC_WORKSPACE_LIST, IPC_WORKSPACE_SAVE_AS, IPC_BACKUP_CREATE_DIALOG, IPC_SYS_READ_FILE, IPC_DSH_IM_OPEN, IPC_DSH_IM_STATUS, IPC_DSH_IM_PROGRESS },
  ] = await Promise.all([
    import('../../src/main/services/internal-host-service'),
    import('../../src/main/ipc/settings-handlers'),
    import('../../src/main/ipc/agent-handlers'),
    import('../../src/main/ipc/workspace-handlers'),
    import('../../src/main/ipc/backup-handlers'),
    import('../../src/main/ipc/sys-handlers'),
    import('../../src/main/ipc/dsh-im-handlers'),
    import('../../src/main/services/agent-service'),
    import('../../src/main/services/settings-service'),
    import('../../src/main/services/keystore-service'),
    import('../../src/main/ipc/broadcast'),
    import('../../src/main/services/paths'),
    import('@shared/ipc-channels'),
  ])
  agentService = agents
  await keystoreService.ready()
  assert.equal(typeof settingsService.getSettings, 'function')

  const sessionId = `probe-${Date.now().toString(36)}`
  const fixtureText = 'education-advisor controlled download\n'
  fixtureDir = path.join(resolveAppDataDir(), 'workspaces', sessionId)
  await mkdir(fixtureDir, { recursive: true })
  await writeFile(path.join(fixtureDir, 'report.txt'), fixtureText, 'utf8')
  // Keep the backup fixture inside this probe's temporary Electron userData.
  await writeFile(path.join(userData, 'settings.json'), JSON.stringify({ probe: marker }), 'utf8')

  hostService = new InternalHostService({ rendererRoot })
  await hostService.start()
  host = await hostService.start()
  probePort = host.port
  const expectedOrigin = `http://127.0.0.1:${probePort}`
  const expectedWsOrigin = `ws://127.0.0.1:${probePort}`
  const expectedWsUrl = `${expectedWsOrigin}/ws`

  win = new BrowserWindow({
    width: 1100,
    height: 800,
    show: false,
    webPreferences: {
      preload: undefined,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  assert.equal(win.webContents.getLastWebPreferences().preload, undefined)
  assert.equal(win.webContents.getLastWebPreferences().nodeIntegration, false)
  // 下面的冒烟 (rendererUiSmoke) 找的是桌面外壳的侧边栏。窗口按外框 1100×800 建, 扣掉边框后内容区剩多少取决于
  // runner 的窗口边框; 紧凑布局的断点已提到 1023px (ADR 0025), 内容区一旦不到 1024, 侧边栏就不在了。
  // 先把「外框换算出来的内容区」记进日志 (取证用), 再赶在页面开始加载之前把内容区钉成桌面窗口的尺寸
  // (建好之后再改尺寸会和页面加载抢先后, 所以放在 loadURL 之前)。
  console.log(`${marker}: same-origin window built as 1100x800 outer -> content ${win.getContentSize().join('x')} before pinning`)
  win.setContentSize(1100, 800)
  const pinnedContentSize = win.getContentSize()
  assert.deepEqual(
    pinnedContentSize,
    [1100, 800],
    `${marker}: same-origin window must be pinned to a desktop-sized 1100x800 content area before load (got ${pinnedContentSize.join('x')})`,
  )
  win.webContents.on('console-message', (event) => {
    const message = String(event.message || '')
    if (isErrorLevel(event.level)) rendererErrors.push(message)
  })
  win.webContents.on('preload-error', (_event, _path, error) => {
    throw new Error(`${marker}: unexpected preload error: ${error.message}`)
  })
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    networkRequests.push({ url: details.url, type: details.resourceType })
    callback({})
  })
  win.webContents.session.webRequest.onCompleted((details) => {
    const row = networkRequests.find((item) => item.url === details.url && item.status === undefined)
    if (row) row.status = details.statusCode
  })
  win.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
    if (new URL(details.url).pathname.startsWith('/im')) {
      const cookie = details.requestHeaders?.Cookie || details.requestHeaders?.cookie || ''
      imExchanges.push({ kind: 'request', url: details.url, cookieNames: String(cookie).split(';').map((part) => part.trim().split('=')[0]).filter(Boolean) })
    }
    callback({ requestHeaders: details.requestHeaders })
  })
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    if (new URL(details.url).pathname.startsWith('/im')) {
      const headers = details.responseHeaders || {}
      const cookies = headers['set-cookie'] || headers['Set-Cookie'] || []
      imExchanges.push({ kind: 'response', url: details.url, status: details.statusCode, location: headers.location || headers.Location, setCookieNames: (Array.isArray(cookies) ? cookies : [cookies]).map((cookie) => String(cookie).trim().split('=')[0]) })
    }
    callback({ responseHeaders: details.responseHeaders })
  })
  win.webContents.session.webRequest.onBeforeRedirect((details) => {
    redirects.push({ status: details.statusCode, to: details.redirectURL })
    if (networkRequests.length < 2000) networkRequests.push({ url: details.redirectURL, type: 'redirect-target' })
  })
  win.webContents.session.webRequest.onErrorOccurred((details) => {
    rendererErrors.push(`request ${details.error}: ${details.url}`)
  })


  registerAgentHandlers(win)
  registerSettingsHandlers(win)
  registerWorkspaceHandlers(win)
  registerBackupHandlers(win)
  registerSysHandlers(win)
  registerDshImHandlers(win)
  await registerProbeGradingReadHandlers()
  // Load the real repository agents.yaml. Full init also starts MCP/schedulers,
  // which is unnecessary for this boot/data-plane probe and can open channels.
  await agents.loadAgents()
  // Observe the native same-origin WebSocket and hello/snapshot frames without
  // replacing production behavior or installing any protocol shim.
  await installHelloObserver(win)

  await win.loadURL(hostService!.entryUrl())
  await withTimeout((async () => {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (win?.isDestroyed()) throw new Error(`${marker}: window destroyed during boot`)
      const ready = await win!.webContents.executeJavaScript(`(() => {
        const root = document.getElementById('root');
        return Boolean(root && root.childElementCount > 0 && !root.textContent.includes('无法连上本机 WebUI'));
      })()`).catch(() => false)
      if (ready) return
      await sleep(100)
    }
    throw new Error(`${marker}: renderer never became ready; first renderer errors: ${rendererErrors.slice(0, 3).join(' | ')}`)
  })(), 'renderer root ready')

  const globals = await win.webContents.executeJavaScript(`({
    apiPresent: 'api' in window,
    requirePresent: typeof require !== 'undefined',
    processPresent: typeof process !== 'undefined',
    BufferPresent: typeof Buffer !== 'undefined',
    electronPresent: 'electron' in window || typeof require === 'function',
    href: location.href,
    protocol: location.protocol,
    clientId: sessionStorage.getItem('ea-webui-client-id'),
    rootTextLength: document.getElementById('root')?.textContent?.length || 0,
    resources: performance.getEntriesByType('resource').map((entry) => entry.name),
    sockets: window.__eaProbeSockets || [],
    helloSnapshot: window.__eaProbeHelloSnapshot || { frames: [], snapshotEvents: [] },
    helloObserver: window.__eaProbeHelloObserver ?? null
  })`)
  websockets = globals.sockets.map((socket) => ({ url: socket.url, status: socket.open ? 101 : undefined }))
  assert.equal(globals.apiPresent, false)
  assert.equal(globals.requirePresent, false)
  assert.equal(globals.processPresent, false)
  assert.equal(globals.BufferPresent, false)
  assert.equal(globals.electronPresent, false)
  assert.equal(globals.protocol, 'http:')
  const finalLocation = new URL(globals.href)
  assert.equal(finalLocation.origin, expectedOrigin)
  assert.equal(finalLocation.pathname, '/')
  assert.equal(finalLocation.search, '', 'bootstrap token must not remain in final location')
  assert.equal(finalLocation.username, '')
  assert.equal(finalLocation.password, '')
  assert.ok(globals.clientId)

  // All calls below execute inside the real renderer against relative,
  // same-origin HTTP/WS endpoints, matching the W3 production data plane.
  const business = await win.webContents.executeJavaScript(`(async () => {
    const clientId = sessionStorage.getItem('ea-webui-client-id');
    let seq = 0;
    const socket = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws');
    const pending = new Map();
    socket.addEventListener('message', (event) => {
      const frame = JSON.parse(event.data);
      if (frame.type === 'event' && frame.channel === ${JSON.stringify(IPC_AGENT_STATUS_UPDATE)}) return;
      if (frame.id && pending.has(frame.id)) {
        const item = pending.get(frame.id);
        pending.delete(frame.id);
        if (frame.type === 'error') item.reject(new Error(frame.message));
        else item.resolve(frame.data);
      }
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('probe websocket failed')), { once: true });
    });
    const invoke = (channel, ...args) => new Promise((resolve, reject) => {
      const id = 'probe-' + (++seq);
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, type: 'invoke', channel, clientId, args }));
    });
    const settings = await invoke(${JSON.stringify(IPC_SETTINGS_GET)});
    const agents = await invoke(${JSON.stringify(IPC_AGENT_LIST)});
    socket.send(JSON.stringify({ id: 'probe-sub', type: 'subscribe', channel: ${JSON.stringify(IPC_AGENT_STATUS_UPDATE)} }));
    const uploadText = 'probe upload: opaque fileId only';
    const uploadResponse = await fetch('/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-File-Name': 'probe.txt', 'X-EA-Client-Id': clientId },
      body: uploadText,
    });
    const upload = await uploadResponse.json();
    const uploadedFile = await invoke(${JSON.stringify(IPC_SYS_READ_FILE)}, upload.fileId);
    const workspace = await invoke(${JSON.stringify(IPC_WORKSPACE_LIST)}, ${JSON.stringify(sessionId)});
    const listed = workspace.files.find((file) => file.path === 'report.txt');
    if (!listed) throw new Error('controlled workspace fixture was not listed');
    const saved = await invoke(${JSON.stringify(IPC_WORKSPACE_SAVE_AS)}, ${JSON.stringify(sessionId)}, listed.fileId);
    const downloadResponse = await fetch(saved.download.url);
    const downloadText = await downloadResponse.text();
    const replayStatus = (await fetch(saved.download.url)).status;
    const backup = await invoke(${JSON.stringify(IPC_BACKUP_CREATE_DIALOG)});
    const backupResponse = await fetch(backup.download.url);
    const backupBytes = new Uint8Array(await backupResponse.arrayBuffer());
    const zipHeader = Array.from(backupBytes.slice(0, 4));
    socket.close();
    return {
      origin: location.origin,
      socketUrl: socket.url,
      uploadUrl: uploadResponse.url,
      downloadUrl: downloadResponse.url,
      backupUrl: backupResponse.url,
      settingsIsObject: Boolean(settings && typeof settings === 'object' && !Array.isArray(settings)),
      settingsHasGeneral: Boolean(settings && settings.general),
      agentsIsArray: Array.isArray(agents),
      agentsCount: Array.isArray(agents) ? agents.length : -1,
      uploadStatus: uploadResponse.status,
      upload,
      uploadedFile,
      workspace,
      saved,
      downloadStatus: downloadResponse.status,
      downloadText,
      replayStatus,
      backup,
      backupStatus: backupResponse.status,
      backupContentType: backupResponse.headers.get('content-type'),
      backupBytes: backupBytes.length,
      zipHeader,
    };
  })()`)

  assert.equal(business.settingsIsObject, true)
  assert.equal(business.settingsHasGeneral, true)
  assert.equal(business.agentsIsArray, true)
  assert.ok(business.agentsCount > 0, 'real repository agents.yaml must yield agents')
  assert.equal(business.uploadStatus, 200)
  assert.equal(business.upload.success, true)
  assert.match(business.upload.fileId, /^f_[A-Za-z0-9_-]{20,}$/)
  assert.deepEqual(Object.keys(business.upload).sort(), ['fileId', 'name', 'size', 'success'])
  assert.equal(business.upload.size, Buffer.byteLength('probe upload: opaque fileId only'))
  assert.equal(business.uploadedFile.success, true)
  assert.equal(business.uploadedFile.path, business.upload.fileId)
  assert.equal(business.uploadedFile.encoding, 'base64')
  assert.equal(Buffer.from(business.uploadedFile.content, 'base64').toString('utf8'), 'probe upload: opaque fileId only')
  const uploadedFileJson = JSON.stringify(business.uploadedFile)
  assert.ok(!uploadedFileJson.includes(resolveAppDataDir()), 'sys:read-file response leaked the host app-data path')
  assert.ok(!uploadedFileJson.includes('internal-host-uploads'), 'sys:read-file response leaked the internal upload directory')
  assert.ok(!/[A-Za-z]:[\\/]/.test(uploadedFileJson), 'sys:read-file response leaked a Windows host path')
  // Remove only this probe's uploaded fixture from the real default internal
  // directory. Path resolution stays in the main process, never in the response.
  const { resolveUploadedFile } = await import('../../src/main/services/webui/file-plane')
  const uploadedFixture = await resolveUploadedFile(business.upload.fileId, {
    ownerClientId: (host as unknown as { clientId: string }).clientId,
    uploadsDir: path.join(resolveAppDataDir(), 'internal-host-uploads'),
  })
  await rm(uploadedFixture.path, { force: true })
  assert.deepEqual(Object.keys(business.workspace.files[0]).sort(), ['fileId', 'path', 'size'])
  assert.match(business.workspace.files[0].fileId, /^f_[A-Za-z0-9_-]{20,}$/)
  assert.equal(business.saved.success, true)
  assert.equal(business.downloadStatus, 200)
  assert.equal(business.downloadText, fixtureText)
  assert.equal(business.replayStatus, 404, 'download tickets are single-use')
  assert.equal(business.backup.success, true)
  assert.equal(business.backupStatus, 200)
  assert.equal(business.backupContentType, 'application/zip')
  assert.deepEqual(business.zipHeader, [0x50, 0x4b, 0x03, 0x04], 'backup download must start with PK ZIP header')
  assert.equal(business.backupBytes, business.backup.bytes)
  assert.ok(business.backup.files > 0)
  assert.equal(business.origin, expectedOrigin)
  assert.equal(business.socketUrl, expectedWsUrl)
  for (const url of [business.uploadUrl, business.downloadUrl, business.backupUrl]) {
    assert.equal(new URL(url).origin, expectedOrigin, `business response left loopback origin: ${url}`)
  }

  // Keep dsh-im startup in its own renderer call so the main-process deadline
  // cannot be delayed by Chromium timer throttling in a hidden window.
  const dshIm = await withTimeout(win.webContents.executeJavaScript(`(async () => {
    const clientId = sessionStorage.getItem('ea-webui-client-id');
    let seq = 0;
    const socket = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws');
    const pending = new Map();
    const progress = [];
    socket.addEventListener('message', (event) => {
      const frame = JSON.parse(event.data);
      if (frame.type === 'event' && frame.channel === ${JSON.stringify(IPC_DSH_IM_PROGRESS)}) progress.push(frame.data);
      if (frame.id && pending.has(frame.id)) {
        const item = pending.get(frame.id);
        pending.delete(frame.id);
        if (frame.type === 'error') item.reject(new Error(frame.message));
        else item.resolve(frame.data);
      }
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('dsh-im probe websocket failed')), { once: true });
    });
    const invoke = (channel, ...args) => new Promise((resolve, reject) => {
      const id = 'dsh-probe-' + (++seq);
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, type: 'invoke', channel, clientId, args }));
    });
    socket.send(JSON.stringify({ id: 'dsh-sub', type: 'subscribe', channel: ${JSON.stringify(IPC_DSH_IM_PROGRESS)} }));
    const deadline = Date.now() + 120000;
    const timeline = [];
    const rememberPhase = (status) => {
      if (status && timeline[timeline.length - 1]?.phase !== status.phase) {
        timeline.push({ at: Date.now(), phase: status.phase, generation: status.generation, ready: status.ready, lastError: status.lastError });
      }
      return status;
    };
    try {
      const opened = await invoke(${JSON.stringify(IPC_DSH_IM_OPEN)});
      if (!opened || !opened.ok) {
        let lastStatus;
        try { lastStatus = rememberPhase(await invoke(${JSON.stringify(IPC_DSH_IM_STATUS)})); } catch {}
        return { stage: 'open-failed', error: opened?.error || 'dsh-im:open returned no success', lastStatus, timeline, progress };
      }
      let lastStatus;
      while (Date.now() < deadline) {
        lastStatus = rememberPhase(await invoke(${JSON.stringify(IPC_DSH_IM_STATUS)}));
        if (lastStatus?.ready) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!lastStatus?.ready) {
        return { stage: 'ready-timeout', error: lastStatus?.lastError || 'dsh-im Host did not become ready within 120 seconds', lastStatus, timeline, progress };
      }
      const controller = new AbortController();
      const imTimer = setTimeout(() => controller.abort(), 15000);
      let imResponse;
      let imHtml = '';
      // 现网漏掉的场景:浏览器里还留着上一次 dsh web(别的端口)的登录 Cookie。
      // 旧代理把它改写后种在 Path=/im/(HttpOnly);这里照同样的路径预埋,必须既不影响面板打开,
      // 也不会让上游会话 Cookie 漏进浏览器。页面在 / 上,读不到 /im/ 下的 Cookie,
      // 所以这一步的判定放在主进程:看线上实际带出的 Cookie 名、响应里的 Set-Cookie,以及整个 Cookie 库。
      document.cookie = 'dsh-auth-PROBE-STALE=v1.stale.probe; path=/im/';
      try {
        imResponse = await fetch('/im/', { signal: controller.signal });
        imHtml = await imResponse.text();
      } catch (error) {
        return { stage: 'proxy-fetch-error', error: String(error && error.message || error), lastStatus, timeline, progress };
      } finally {
        clearTimeout(imTimer);
      }
      return {
        stage: 'proxy-check',
        proxyUrl: imResponse.url,
        lastStatus,
        timeline,
        progress,
        proxyStatus: imResponse.status,
        proxyContentType: imResponse.headers.get('content-type'),
        proxyBytes: imResponse.length,
        proxyHasHtml: /<html|<!doctype/i.test(imHtml),
        proxyBodySnippet: imHtml.slice(0, 300),
        proxyUnauthorized: imResponse.status === 401,
        proxyForbidden: imResponse.status === 403,
      };
    } finally {
      socket.close();
    }
  })()`), 'dsh-im open/ready/proxy', 125_000).catch((error) => {
    stopDshImHost()
    return { stage: 'open-timeout', error: String(error && error.message || error), timeline: [], progress: [] }
  })

  const frames = globals.helloSnapshot.frames
  const hello = frames.find((frame) => frame.type === 'hello')
  const snapshot = frames.find((frame) => frame.type === 'snapshot')
  assert.ok(hello, 'renderer WebSocket listener must receive hello')
  assert.ok(snapshot, 'renderer WebSocket listener must receive snapshot')
  assert.equal(typeof hello.generation, 'number')
  assert.equal(typeof snapshot.generation, 'number')
  assert.ok(hello.generation >= 1 && snapshot.generation >= 1)
  assert.ok(Array.isArray(hello.capabilities) && Array.isArray(snapshot.capabilities))
  assert.ok(globals.helloSnapshot.snapshotEvents.some((event) => event?.generation === snapshot.generation), 'renderer must dispatch ea:host-snapshot')

  const browser = await probeHttpsBrowser({
    rendererRoot,
    rootDir,
    legacyToken: (host as unknown as { token: string }).token,
    settingsChannel: IPC_SETTINGS_GET,
    readFileChannel: IPC_SYS_READ_FILE,
  })

  const dshStatus = dshIm?.lastStatus
  // 预埋的旧 Cookie 确实随请求发出去了,面板照样打开;响应里只多了一条让它过期的 Set-Cookie;
  // 浏览器 Cookie 库里(任何路径,含 HttpOnly)都没留下上游会话 Cookie。
  const imDocumentUrl = `${expectedOrigin}/im/`
  const sentNames = imExchanges.filter((item) => item.kind === 'request' && item.url === imDocumentUrl).flatMap((item) => item.cookieNames as string[])
  const setCookieNames = imExchanges.filter((item) => item.kind === 'response' && item.url === imDocumentUrl).flatMap((item) => item.setCookieNames as string[])
  const storedAuthCookies = (await win!.webContents.session.cookies.get({}))
    .filter((cookie) => /^dsh-auth-/.test(cookie.name) && cookie.value !== '')
    .map((cookie) => `${cookie.name} (Path=${cookie.path})`)
  const staleCookieValid = sentNames.includes('dsh-auth-PROBE-STALE')
    && setCookieNames.length > 0
    && setCookieNames.every((name) => name === 'dsh-auth-PROBE-STALE')
    && storedAuthCookies.length === 0
  const dshProxyValid = dshIm?.proxyStatus === 200 && dshIm?.proxyHasHtml && !dshIm?.proxyUnauthorized && !dshIm?.proxyForbidden && new URL(dshIm.proxyUrl).origin === expectedOrigin
  const staleCookie = { status: staleCookieValid ? 'PASS' : 'FAIL', sentNames, setCookieNames, storedAuthCookies }
  const dshImFeature = dshIm?.stage === 'proxy-fetch-error'
    ? {
        status: 'FAIL',
        stage: dshIm.stage,
        reason: dshIm.error,
        hostPhase: dshStatus?.phase,
        generation: dshStatus?.generation,
        timeline: dshIm.timeline,
        progress: dshIm.progress,
        redirects,
        imExchanges,
      }
    : dshIm?.stage === 'proxy-check'
    ? {
        status: dshProxyValid && staleCookieValid ? 'PASS' : 'FAIL',
        stage: dshIm.stage,
        hostPhase: dshStatus?.phase,
        generation: dshStatus?.generation,
        proxyStatus: dshIm.proxyStatus,
        proxyContentType: dshIm.proxyContentType,
        proxyBytes: dshIm.proxyBytes,
        proxyHasHtml: dshIm.proxyHasHtml,
        proxyBodySnippet: dshIm.proxyBodySnippet,
        proxyUnauthorized: dshIm.proxyUnauthorized,
        proxyForbidden: dshIm.proxyForbidden,
        staleCookie,
        timeline: dshIm.timeline,
        progress: dshIm.progress,
      }
    : {
        status: 'SKIP',
        stage: dshIm?.stage || 'unknown',
        reason: `${dshIm?.stage || 'unknown'}: ${dshIm?.error || 'dsh-im Host not ready'}`,
        openAttempted: true,
        hostPhase: dshStatus?.phase,
        hostReady: dshStatus?.ready,
        lastError: dshStatus?.lastError,
        networkDependencyIndicated: /依赖|pnpm|network|download|ENOTFOUND|ECONN|ETIMEDOUT/i.test(String(dshIm?.error || '')),
        timeline: dshIm?.timeline,
        progress: dshIm?.progress,
      }
  if (dshImFeature.status === 'FAIL') {
    throw new Error(`dsh-im /im/ proxy validation failed: ${JSON.stringify(dshImFeature)}`)
  }

  // 远程面(手机经中继)的连接中心:真远程网关 + 中继替身 + 一台独立 session 的「手机」。
  const remoteFaceConnectionCenter = dshImFeature.status === 'PASS'
    ? await withTimeout(probeRemoteFace(rendererRoot), 'remote face connection center', 90_000)
    : { status: 'SKIP', reason: 'dsh-im Host not ready in this environment' }
  if (remoteFaceConnectionCenter.status !== 'PASS') {
    throw new Error(`remote face connection center validation failed: ${JSON.stringify(remoteFaceConnectionCenter)}`)
  }

  // 远程面第二段:接上真实 Go 中继 + Agent(二进制由 runner 临时构建;没给、或 dsh-im 宿主没起来就 SKIP)。
  // 真出问题函数自己会抛(中继限流修好之后不再有 LIMITED 这个中间态),能返回的只有 PASS。
  const relayBin = process.env.EA_PROBE_RELAY_BIN
  const remoteFaceViaRealRelay = dshImFeature.status !== 'PASS'
    ? { status: 'SKIP', reason: 'dsh-im Host not ready in this environment' }
    : relayBin
      ? await withTimeout(probeRemoteFaceViaRelay(relayBin), 'remote face via real relay', 240_000)
      : { status: 'SKIP', reason: 'EA_PROBE_RELAY_BIN not set (Go relay binary was not built)' }

  const eventPayload = { probe: marker, at: Date.now() }
  // 对话状态事件的真实形态带运行号与发起连接的身份。beta.24–29 的回归里带运行号的事件哪条连接也收不到
  // (网关按范围键判归属, 运行号从不登记)——只验一条不带范围的事件照不出来, 这里按真实形态再验一遍,
  // 并确认点名了别的连接的事件不会被转发过来。
  const scopedEventPayload: { agentId: string; status: string; source: string; runId: string; at: number; clientId?: string } = {
    agentId: 'probe-agent',
    status: 'running',
    source: 'ui',
    runId: `probe-run-${marker}`,
    at: Date.now(),
  }
  const probeEventChannel = JSON.stringify(IPC_AGENT_STATUS_UPDATE)
  const probeEventSocketUrl =
    "(location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws'"
  const probeClientId = await withTimeout(
    win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const socket = new WebSocket(${probeEventSocketUrl});
      const timer = setTimeout(() => reject(new Error('probe event socket: no hello')), 10000);
      window.__eaProbeEvents = { socket, received: [] };
      socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 'event-sub', type: 'subscribe', channel: ${probeEventChannel} })));
      socket.addEventListener('message', (event) => {
        const frame = JSON.parse(event.data);
        if (frame.type === 'hello') {
          clearTimeout(timer);
          resolve(frame.clientId);
        }
        if (frame.type === 'event' && frame.channel === ${probeEventChannel}) {
          window.__eaProbeEvents.received.push(frame.data);
        }
      });
    })`),
    'probe event socket hello',
  )
  assert.ok(typeof probeClientId === 'string' && probeClientId.length > 0, 'hello frame must carry the client id')
  // Allow the renderer subscription to reach the gateway before fanout.
  await sleep(200)
  fanoutWebUi(IPC_AGENT_STATUS_UPDATE, eventPayload)
  scopedEventPayload.clientId = probeClientId
  fanoutWebUi(IPC_AGENT_STATUS_UPDATE, scopedEventPayload)
  fanoutWebUi(IPC_AGENT_STATUS_UPDATE, {
    ...scopedEventPayload,
    runId: `${scopedEventPayload.runId}-elsewhere`,
    clientId: 'probe-client-not-connected',
  })
  const receivedEvents = await withTimeout(
    win.webContents.executeJavaScript(`new Promise((resolve) => {
      const state = window.__eaProbeEvents;
      const finish = () => {
        state.socket.close();
        resolve(state.received);
      };
      const timer = setTimeout(finish, 3000);
      const poll = () => {
        if (state.received.length >= 2) setTimeout(() => { clearTimeout(timer); finish(); }, 300);
        else setTimeout(poll, 50);
      };
      poll();
    })`),
    'subscribed event delivery',
  )
  assert.deepEqual(receivedEvents, [eventPayload, scopedEventPayload])

  await sleep(200)
  const urls = [...new Set([...networkRequests.map((item) => item.url), ...websockets.map((item) => item.url)])]
  assert.ok(urls.includes(`${expectedOrigin}/`), 'real same-origin document must be observed')
  assert.ok(urls.some((url) => url.startsWith(`${expectedOrigin}/assets/`)), 'static assets must load from the loopback origin')
  assert.ok(websockets.some((item) => item.url === expectedWsUrl && item.status === 101), 'renderer WS must be same-origin loopback endpoint with 101')
  assert.ok(redirects.some((item) => item.status === 303 && item.to === `${expectedOrigin}/`), 'bootstrap must 303 to the clean same-origin root')
  const resourceEntries = globals.resources.length
    ? globals.resources.filter((url) => !url.startsWith('data:'))
    : urls.filter((url) => url.startsWith(`${expectedOrigin}/assets/`))
  assert.ok(resourceEntries.length > 0)
  for (const url of urls) {
    if (url.startsWith('data:')) continue
    const origin = new URL(url).origin
    assert.ok(origin === expectedOrigin || origin === expectedWsOrigin, `cross-origin request: ${url}`)
  }
  assert.equal(nativeIpcCalls, 0, `native ipcMain callbacks were invoked: ${JSON.stringify(nativeChannels)}`)
  // W3 disables legacy native IPC registration by default; successful business
  // RPCs above prove the shared handler registry is populated.

  // 真实渲染层冒烟(只看结构,不依赖界面语言):侧栏底部最左的手机图标 → 弹层能开能关、
  // 「远程访问设置」深链到远程分区;设置「连接中心」卡里嵌的 dsh-im 面板真的挂出来。
  const rendererUiSmoke = await withTimeout(
    win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const until = async (probe, ms) => {
        for (const end = Date.now() + ms; Date.now() < end; ) {
          const value = probe();
          if (value) return value;
          await sleep(100);
        }
        return null;
      };
      const out = {};
      // 侧边栏里的入口要等: 外壳与能力位 (网关 hello 之后才有) 有一样还没到, 这个查询就是 null。
      // 以前不等、直接取 —— 没等到只剩一句「Cannot read properties of null (reading 'querySelector')」,
      // 看不出是外壳不对 (内容区太窄、走了紧凑布局) 还是还没渲染出来。
      const entry = await until(() => document.querySelector('aside [data-testid="remote-access-entry"]'), 30000);
      if (!entry) {
        out.entryMissing = {
          innerWidth,
          innerHeight,
          viewport: document.documentElement.dataset.viewport ?? null,
          sidebar: Boolean(document.querySelector('aside nav')),
          tabbar: Boolean(document.querySelector('[data-testid="compact-tabbar"]')),
          hash: location.hash,
        };
        return out;
      }
      out.entryFirstInToolRow = Boolean(entry && entry.parentElement && entry.parentElement.firstElementChild === entry);
      entry.querySelector('button').click();
      const panel = await until(() => document.querySelector('[data-testid="remote-access-panel"]'), 8000);
      out.panelOpened = Boolean(panel);
      out.panelShowsState = Boolean(panel && panel.querySelector('[data-testid="remote-access-panel-dot"]'));
      out.panelHasQrActions = Boolean(panel && panel.querySelector('[data-testid="remote-access-open-settings"]'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      out.panelClosedOnEsc = Boolean(await until(() => (document.querySelector('[data-testid="remote-access-panel"]') ? null : true), 8000));
      entry.querySelector('button').click();
      const openSettings = await until(() => document.querySelector('[data-testid="remote-access-panel"] [data-testid="remote-access-open-settings"]'), 8000);
      out.panelReopens = Boolean(openSettings);
      if (openSettings) openSettings.click();
      const section = await until(() => (location.hash.indexOf('#/settings#remote') === 0 ? document.querySelector('[data-testid="remote-access-section"]') : null), 20000);
      out.deepLinkedToRemoteBlock = Boolean(section);
      out.remoteAnchorRevealed = Boolean(section && document.getElementById('remote'));
      out.officialRelayShownWhenSwitchOff = Boolean(section && section.querySelector('[data-testid="remote-relay-official"]'));
      out.remoteSwitchCount = section ? section.querySelectorAll('[role="switch"]').length : -1;
      const card = document.getElementById('connection');
      const headerToggle = card ? card.querySelector(':scope > div > button[aria-expanded]') : null;
      out.cardHasPhoneIconOutsideToggle = Boolean(card && card.querySelector('[data-testid="remote-access-entry"]') && headerToggle && !headerToggle.contains(card.querySelector('[data-testid="remote-access-entry"]')));
      if (headerToggle) headerToggle.click();
      const frame = await until(() => (card ? card.querySelector('iframe[title="dsh-im"]') : null), 15000);
      out.settingsFrameSrc = frame ? frame.getAttribute('src') : null;
      let rendered = false;
      for (const end = Date.now() + 45000; Date.now() < end && !rendered; ) {
        try {
          const doc = frame ? frame.contentDocument : null;
          const root = doc ? doc.getElementById('root') : null;
          rendered = Boolean(doc && doc.readyState === 'complete' && root && root.childElementCount > 0);
        } catch (error) {
          rendered = false;
        }
        if (!rendered) await sleep(250);
      }
      out.settingsPanelRendered = rendered;
      return out;
    })()`),
    'renderer UI smoke',
    150_000,
  )
  assert.deepEqual(
    { ...rendererUiSmoke, settingsPanelRendered: undefined },
    {
      entryFirstInToolRow: true,
      panelOpened: true,
      panelShowsState: true,
      panelHasQrActions: true,
      panelClosedOnEsc: true,
      panelReopens: true,
      deepLinkedToRemoteBlock: true,
      remoteAnchorRevealed: true,
      officialRelayShownWhenSwitchOff: true,
      remoteSwitchCount: 3,
      cardHasPhoneIconOutsideToggle: true,
      settingsFrameSrc: '/im/',
      settingsPanelRendered: undefined,
    },
    `renderer UI smoke: ${JSON.stringify(rendererUiSmoke)}`,
  )
  // 面板挂出来要 dsh-im 宿主在跑;本机没有随包依赖时宿主那一步是 SKIP,这里同样不断言。
  if (dshImFeature.status === 'PASS') {
    assert.equal(rendererUiSmoke.settingsPanelRendered, true, `settings connection center panel did not render: ${JSON.stringify(rendererUiSmoke)}`)
  }
  assert.equal(nativeIpcCalls, 0, 'renderer UI smoke must not reach native ipcMain')

  const port = host.port
  await cleanup()
  assert.equal(nativeIpcCalls, 0)

  return {
    status: 'PASS',
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    page: { url: globals.href, apiPresent: false, electronGlobalsPresent: false, tokenInLocation: false },
    sameOrigin: { origin: expectedOrigin, document: `${expectedOrigin}/`, ws: expectedWsUrl, handshake: 101, bootstrapRedirect: 303, resources: resourceEntries.length, requestCount: networkRequests.length },
    browser,
    business: {
      settingsRead: true,
      agentListCount: business.agentsCount,
      eventDelivered: true,
      upload: { fileId: business.upload.fileId, size: business.upload.size, pathDisclosed: false, readBack: { status: 'PASS', contentMatches: true, pathIsOpaqueFileId: true, hostPathDisclosed: false } },
      controlledDownload: { status: 200, replayStatus: 404, bytes: Buffer.byteLength(fixtureText) },
      backupZip: { status: 'PASS', httpStatus: 200, contentType: 'application/zip', header: business.zipHeader, bytes: business.backupBytes, files: business.backup.files },
      dshIm: dshImFeature,
      remoteFaceConnectionCenter,
      remoteFaceViaRealRelay,
      rendererUiSmoke,
      rendererHelloSnapshot: { status: 'PASS', observer: globals.helloObserver, helloGeneration: hello.generation, snapshotGeneration: snapshot.generation, snapshotEventReceived: true, capabilities: snapshot.capabilities.length },
    },
    nativeIpcCalls,
    registeredNativeChannels: nativeChannels.length,
    cleanup: { port, portClosed: true, browserPort: browser.port, browserPortClosed: browser.portClosed, windowDestroyed: true, browserWindowDestroyed: browser.windowDestroyed, hostStopped: true },
    rendererErrors,
    observedUrls: [...urls, ...browser.observedUrls].map((url) => {
      try {
        const parsed = new URL(url)
        if (parsed.searchParams.has('k')) parsed.searchParams.set('k', '<redacted>')
        return parsed.href
      } catch {
        return url
      }
    }),
  }
}

/**
 * 远程面的连接中心:真远程网关(remote-web / teacher / 外部前缀 / 远程 CSP)前面立一个
 * 「中继替身」——按 Go Relay 的口径剥掉 /app/<deviceId>/ 前缀、洗掉 Cookie 与 Authorization、
 * 补上桥接 Bearer——再让一台「手机」(独立 session 的真实浏览器)用与应用相同的 sandbox 属性
 * 把 /app/<deviceId>/im/ 嵌进 iframe。量的是:文档能被同源嵌入、不被远程 CSP 拦、
 * 不带 Cookie 也拿得到面板、浏览器里不落上游登录 Cookie。
 */
async function probeRemoteFace(rendererRoot: string): Promise<Record<string, unknown>> {
  const { startWebUiGateway } = await import('../../src/main/services/webui/gateway')
  const { remoteWebSecurityHeaders } = await import('../../src/main/services/webui/security')
  const deviceId = randomBytes(32).toString('base64url').slice(0, 43)
  const externalBasePath = `/app/${deviceId}`
  const bridgeToken = randomBytes(32).toString('base64url')
  const security = remoteWebSecurityHeaders([])
  const exchanges: Array<{ url: string; cookie: boolean; status: number; frameOptions?: string; csp?: string }> = []
  let gatewayPort = 0

  const stripPrefix = (raw: string | undefined): string | null => {
    const pathname = raw ?? '/'
    return pathname.startsWith(`${externalBasePath}/`) ? pathname.slice(externalBasePath.length) : null
  }
  const scrubbedHeaders = (raw: string[]): http.OutgoingHttpHeaders => {
    const headers: http.OutgoingHttpHeaders = {}
    for (let index = 0; index < raw.length; index += 2) {
      const lower = raw[index].toLowerCase()
      if (['cookie', 'authorization', 'host', 'connection'].includes(lower)) continue
      headers[lower] = raw[index + 1]
    }
    headers.host = `127.0.0.1:${gatewayPort}`
    headers.authorization = `Bearer ${bridgeToken}`
    if (headers.upgrade) headers.connection = 'Upgrade'
    return headers
  }

  relayStandIn = http.createServer((req, res) => {
    const target = stripPrefix(req.url)
    if (target === '/__probe-frame') {
      // 「手机」上打开的应用页面:同源父文档,带与应用相同的远程 CSP(frame-src 'self')。
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...security })
      res.end(`<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><iframe id="im" title="dsh-im" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads" style="width:900px;height:600px;border:0" src="${externalBasePath}/im/"></iframe></body></html>`)
      return
    }
    if (target === null) {
      res.writeHead(404).end('not found')
      return
    }
    const hadCookie = Boolean(req.headers.cookie)
    const outgoing = http.request(
      { host: '127.0.0.1', port: gatewayPort, method: req.method, path: target, headers: scrubbedHeaders(req.rawHeaders) },
      (incoming) => {
        const headers = { ...incoming.headers }
        delete headers.connection
        delete headers['keep-alive']
        delete headers['transfer-encoding']
        const row = { url: target, cookie: hadCookie, status: incoming.statusCode ?? 0 }
        exchanges.push(
          target === '/im/'
            ? { ...row, frameOptions: (headers['x-frame-options'] as string | undefined) ?? '', csp: (headers['content-security-policy'] as string | undefined) ?? '' }
            : row,
        )
        res.writeHead(incoming.statusCode ?? 502, headers)
        incoming.pipe(res)
      },
    )
    outgoing.on('error', () => res.destroy())
    req.pipe(outgoing)
  })
  relayStandIn.on('upgrade', (req, socket, head) => {
    const target = stripPrefix(req.url)
    if (target === null) {
      socket.destroy()
      return
    }
    const headers = scrubbedHeaders(req.rawHeaders)
    const upstream = net.connect(gatewayPort, '127.0.0.1', () => {
      const lines = [`${req.method} ${target} HTTP/1.1`]
      for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`)
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head.length) upstream.write(head)
    })
    socket.pipe(upstream).pipe(socket)
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
  })
  await new Promise<void>((resolve, reject) => {
    relayStandIn!.once('error', reject)
    relayStandIn!.listen(0, '127.0.0.1', resolve)
  })
  const relayOrigin = `http://127.0.0.1:${(relayStandIn.address() as net.AddressInfo).port}`

  remoteGateway = await startWebUiGateway({
    port: 0,
    token: bridgeToken,
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot,
    uploadsDir: path.join(rootDir, 'remote-web-uploads'),
    tokenCookieName: 'ea_remote_k',
    clientCookieName: 'ea_remote_cid',
    principalForRequest: () => 'teacher',
    surface: 'remote-web',
    allowedOrigins: [relayOrigin],
    extraSecurityHeaders: security,
    externalBasePath,
  })
  gatewayPort = remoteGateway.port

  phoneWin = new BrowserWindow({
    width: 1000,
    height: 700,
    show: false,
    webPreferences: { preload: undefined, contextIsolation: true, nodeIntegration: false, sandbox: true, session: session.fromPartition(`ea-webui-probe-remote-${process.pid}`) },
  })
  const consoleErrors: string[] = []
  const consoleAll: string[] = []
  phoneWin.webContents.on('console-message', (event) => {
    consoleAll.push(`${event.level}:${String(event.message || '').slice(0, 220)}`)
    if (isErrorLevel(event.level)) consoleErrors.push(String(event.message || ''))
  })
  await phoneWin.loadURL(`${relayOrigin}${externalBasePath}/__probe-frame`)

  const readFrame = () => phoneWin!.webContents.executeJavaScript(`(() => {
    const frame = document.getElementById('im');
    const doc = frame && frame.contentDocument;
    if (!doc) return null;
    const root = doc.getElementById('root');
    return {
      contentType: doc.contentType,
      readyState: doc.readyState,
      rootChildren: root ? root.childElementCount : -1,
      title: doc.title,
      text: (doc.body && doc.body.textContent || '').slice(0, 200),
    };
  })()`).catch(() => null)
  let doc: Awaited<ReturnType<typeof readFrame>> = null
  for (const deadline = Date.now() + 45_000; Date.now() < deadline; ) {
    doc = await readFrame()
    if (doc && doc.contentType === 'text/html' && doc.readyState === 'complete') break
    await sleep(100)
  }
  // 面板的脚本要经远程 CSP(script-src 'self')放行才跑得起来:等它把界面挂出来,最多再等 15 秒。
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; ) {
    if (doc && doc.rootChildren > 0) break
    doc = await readFrame()
    await sleep(250)
  }
  const storedAuthCookies = (await phoneWin.webContents.session.cookies.get({}))
    .filter((cookie) => /^dsh-auth-/.test(cookie.name) && cookie.value !== '')
    .map((cookie) => `${cookie.name} (Path=${cookie.path})`)
  const diagnostics = await phoneWin.webContents.executeJavaScript(`(() => {
    const doc = document.getElementById('im').contentDocument;
    if (!doc) return null;
    const view = doc.defaultView;
    return {
      scripts: doc.querySelectorAll('script').length,
      bodyLength: doc.body ? doc.body.innerHTML.length : -1,
      resources: view.performance.getEntriesByType('resource').map((entry) => entry.name.replace(view.location.origin, '').slice(0, 110) + ' ' + Math.round(entry.duration) + 'ms').slice(0, 40),
      bodyTail: doc.body ? doc.body.innerHTML.slice(-300) : '',
    };
  })()`).catch((error: unknown) => `diagnostics failed: ${String(error)}`)
  const document_ = exchanges.find((item) => item.url === '/im/')
  const blocked = consoleErrors.filter((message) => /Content Security Policy|frame-ancestors|X-Frame-Options/i.test(message))
  const authError = doc ? /authentication required|dsh-im (?:session unavailable|host is not ready|proxy failed)/i.test(doc.text) : true
  const subResources = exchanges.filter((item) => item.url.startsWith('/im/') && item.url !== '/im/')
  const result = {
    status: 'PASS' as const,
    externalBasePath,
    document: doc,
    documentExchange: document_,
    subResources: subResources.length,
    subResourceFailures: subResources.filter((item) => item.status >= 400).slice(0, 10),
    cookieSeenByRelay: exchanges.some((item) => item.cookie),
    storedAuthCookies,
    consoleErrors: consoleErrors.slice(0, 10),
    diagnostics,
    consoleAll: consoleAll.slice(-25),
    exchanges: exchanges.map((item) => `${item.url.slice(0, 100)} -> ${item.status}`),
  }
  assert.ok(document_, `remote /im/ document was never requested through the relay stand-in: ${JSON.stringify(result)}`)
  assert.equal(document_.status, 200, `remote /im/ status: ${JSON.stringify(result)}`)
  assert.equal(document_.cookie, false, 'the relay stand-in must strip cookies; a Cookie header reached the document request')
  assert.equal(document_.frameOptions, '', `remote /im/ must not carry X-Frame-Options: ${JSON.stringify(result)}`)
  assert.match(document_.csp, /frame-ancestors 'self'/, `remote /im/ CSP must allow same-origin framing: ${JSON.stringify(result)}`)
  assert.ok(doc && doc.contentType === 'text/html' && doc.readyState === 'complete', `remote /im/ iframe document did not load (blocked from framing?): ${JSON.stringify({ ...result, consoleErrors })}`)
  assert.equal(authError, false, `remote /im/ shows an auth/proxy error: ${JSON.stringify(result)}`)
  assert.ok((doc?.rootChildren ?? 0) > 0, `remote /im/ page scripts did not render the panel: ${JSON.stringify({ ...result, consoleErrors })}`)
  assert.equal(blocked.length, 0, `browser blocked something in the remote /im/ frame: ${JSON.stringify(blocked)}`)
  assert.equal(subResources.length > 0, true, 'remote /im/ loaded no sub-resources through the relay stand-in')
  assert.deepEqual(result.subResourceFailures, [], `remote /im/ sub-resources failed: ${JSON.stringify(result.subResourceFailures)}`)
  assert.equal(storedAuthCookies.length, 0, `upstream login cookie leaked into the phone browser: ${JSON.stringify(storedAuthCookies)}`)
  return result
}

/**
 * 中继自己提供的三个入口页(配对 / 恢复 / 申请)在手机宽度下的布局。这几页不在应用里,应用页面的手机宽度扫描覆盖不到它们;
 * 配对页曾整页横向溢出(输入框写死 cols=70)、内容贴着屏幕左缘(没套 <main>)、输入框是浏览器默认的 13px 等宽字
 * (iOS 上聚焦会把整页放大)。这里经真中继取回这三页,按三种手机宽度各量一遍:不横向溢出;正文离屏幕左右边缘至少 12px;
 * 输入控件字号不小于 16px;按钮与链接不小于 48px 高;实验标签不折成几行;viewport 带 viewport-fit=cover;关掉了下拉刷新;
 * 页面没有控制台报错。
 * 恢复页不带设备号时只有「去配对页」链接,申请页没有申请码时表单是隐藏的——量之前先把它们显示出来(只看布局,不走流程)。
 */
async function probeRelayEntryPages(relayOrigin: string): Promise<Record<string, unknown>> {
  const entrySession = session.fromPartition(`ea-webui-probe-entry-${process.pid}`)
  const sampleChoice = `(() => {
    const label = document.createElement('label'); label.className = 'choice';
    const box = document.createElement('input'); box.type = 'checkbox';
    const text = document.createElement('span'); text.textContent = ${JSON.stringify('测绘小灯泡的伏安特性曲线（实验名称较长，用来检验换行）')};
    const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = '电学';
    label.append(box, text, tag);
    document.getElementById('experiments').append(label);
  })()`
  const pages = [
    { name: 'pair', route: '/pair', prepare: '' },
    { name: 'resume', route: '/resume', prepare: `document.getElementById('retry').hidden = false` },
    {
      name: 'apply',
      route: '/apply',
      prepare: `document.getElementById('form').hidden = false; document.getElementById('catalogState').textContent = ''; ${sampleChoice}`,
    },
  ]
  const viewports = [
    [390, 844],
    [375, 667],
    [320, 568],
  ]
  const measure = `(() => {
    const shown = (element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; };
    const box = (element) => { const rect = element.getBoundingClientRect(); return { tag: element.tagName.toLowerCase() + (element.id ? '#' + element.id : ''), right: rect.right, height: rect.height, fontSize: parseFloat(getComputedStyle(element).fontSize) }; };
    const documentElement = document.documentElement;
    const mains = [...document.querySelectorAll('main')];
    const main = mains.length === 1 ? mains[0] : null;
    const mainStyle = main ? getComputedStyle(main) : null;
    const wide = [...document.querySelectorAll('body *')]
      .filter((element) => shown(element) && element.getBoundingClientRect().right > documentElement.clientWidth + 0.5)
      .slice(0, 3)
      .map(box);
    const controls = [...document.querySelectorAll('input, textarea, select')]
      .filter((element) => shown(element) && element.type !== 'checkbox' && element.type !== 'radio')
      .map(box);
    const taps = [...document.querySelectorAll('button, a')].filter(shown).map(box);
    const tags = [...document.querySelectorAll('.tag')].filter(shown).map((element) => ({ height: element.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(element).lineHeight) }));
    return {
      viewportWidth: documentElement.clientWidth,
      overflowX: Math.max(documentElement.scrollWidth, document.body.scrollWidth) - documentElement.clientWidth,
      wide,
      mains: mains.length,
      inset: main ? Math.min(parseFloat(mainStyle.paddingLeft), parseFloat(mainStyle.paddingRight)) : 0,
      minControlFontSize: controls.reduce((min, item) => Math.min(min, item.fontSize), Infinity),
      minTapHeight: taps.reduce((min, item) => Math.min(min, item.height), Infinity),
      wrappedTags: tags.filter((tag) => tag.height > tag.lineHeight + 1).length,
      viewportFitCover: /viewport-fit\\s*=\\s*cover/.test((document.querySelector('meta[name="viewport"]') || { content: '' }).content),
      overscrollContained: [documentElement, document.body].some((element) => getComputedStyle(element).overscrollBehaviorY === 'contain'),
    };
  })()`
  type Measurement = {
    viewportWidth: number
    overflowX: number
    wide: Array<{ tag: string; right: number }>
    mains: number
    inset: number
    minControlFontSize: number
    minTapHeight: number
    wrappedTags: number
    viewportFitCover: boolean
    overscrollContained: boolean
  }
  const readable = (value: number) => (Number.isFinite(value) ? String(value) : '-')
  const pagesSummary: Record<string, Record<string, string>> = {}
  const problems: string[] = []
  for (const [width, height] of viewports) {
    // 每种宽度单开一个窗口:创建时给的内容尺寸是准的;建好再改尺寸,在 Windows 上会和页面加载抢先后。
    const win = new BrowserWindow({
      width,
      height,
      useContentSize: true,
      show: false,
      webPreferences: { preload: undefined, contextIsolation: true, nodeIntegration: false, sandbox: true, session: entrySession, backgroundThrottling: false },
    })
    try {
      let consoleErrors: string[] = []
      // Electron 45 起 level 是字符串;旧版是数字(3 = error)。两种都认。
      win.webContents.on('console-message', (event) => {
        if (event.level === 'error' || event.level === 3) consoleErrors.push(String(event.message || '').slice(0, 200))
      })
      for (const page of pages) {
        consoleErrors = []
        await win.loadURL(`${relayOrigin}${page.route}`)
        if (page.prepare) await win.webContents.executeJavaScript(page.prepare)
        const measured = (await win.webContents.executeJavaScript(measure)) as Measurement
        const label = `${page.name} ${width}x${height}`
        pagesSummary[page.name] ??= {}
        pagesSummary[page.name][`${width}x${height}`] = `overflow=${measured.overflowX} inset=${measured.inset} font=${readable(measured.minControlFontSize)} tap=${readable(measured.minTapHeight)}`
        // 竖向滚动条占位时 clientWidth 会窄十几像素;只防「窗口根本不是手机宽度」。
        if (measured.viewportWidth > width || measured.viewportWidth < width - 20) problems.push(`${label}: viewport is ${measured.viewportWidth}px wide, expected about ${width}`)
        if (measured.overflowX > 0) problems.push(`${label}: page scrolls sideways by ${measured.overflowX}px (${measured.wide.map((item) => `${item.tag} to ${Math.round(item.right)}px`).join(', ')})`)
        if (measured.mains !== 1 || measured.inset < 12) problems.push(`${label}: content is not inset from the screen edge (main=${measured.mains}, inset=${measured.inset})`)
        if (measured.minControlFontSize < 16) problems.push(`${label}: a text control uses ${measured.minControlFontSize}px type (iOS zooms the whole page in below 16px)`)
        if (measured.minTapHeight < 48) problems.push(`${label}: a button or link is only ${measured.minTapHeight}px tall`)
        if (measured.wrappedTags > 0) problems.push(`${label}: ${measured.wrappedTags} experiment tag(s) wrap onto several lines`)
        if (!measured.viewportFitCover) problems.push(`${label}: viewport meta lacks viewport-fit=cover`)
        if (!measured.overscrollContained) problems.push(`${label}: pull-to-refresh is not disabled`)
        if (consoleErrors.length) problems.push(`${label}: console errors ${JSON.stringify(consoleErrors)}`)
      }
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
  }
  return { status: problems.length ? 'FAIL' : 'PASS', problems, pages: pagesSummary }
}

/**
 * 远程面的连接中心(第二段):真实 Go 中继 + 真实 Agent 接在真远程网关前面。
 * 中继替身验的是网关这一侧的口径(洗头、外部前缀、可嵌入);这一段验的是接上真中继之后仍然成立——
 * 配对页换到中继会话、应用页面经隧道挂出来、设置里的连接中心经真隧道加载出面板。
 * 替身模拟不到的东西也在这里现形:中继按来源 IP 限流,这里把经中继的每个请求的状态码都记下来。
 * 中继二进制由 scripts/verify-webui-boot.mjs 从 server/ 临时构建(EA_PROBE_RELAY_BIN);没给就由调用方 SKIP。
 */
async function probeRemoteFaceViaRelay(relayBin: string): Promise<Record<string, unknown>> {
  const { startWebUiGateway } = await import('../../src/main/services/webui/gateway')
  const { remoteWebSecurityHeaders } = await import('../../src/main/services/webui/security')
  const { remoteAccessService } = await import('../../src/main/services/remote-access/remote-access-service')
  // 设备标识与 device-identity.ts 同算法:sha256('ea-remote-device-v1\0' + SPKI DER) 的前 32 字节。
  // 不走 getOrCreateRemoteDeviceIdentity():它要 keystore + safeStorage,无桌面环境的 CI 里不一定有。
  const keyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const privateKey = keyPair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
  const spki = createPublicKey(keyPair.privateKey).export({ format: 'der', type: 'spki' })
  const deviceId = createHash('sha256').update('ea-remote-device-v1\0').update(spki).digest().subarray(0, 32).toString('base64url')
  const externalBasePath = `/app/${deviceId}`
  const bridgeToken = randomBytes(32).toString('base64url')
  // 远程 CSP 只放行应用自带的内联脚本(按 index.html 现算哈希):与 RemoteAccessService 用同一个函数。
  const inlineScriptHashes = (remoteAccessService as unknown as { inlineScriptHashes(root: string): string[] }).inlineScriptHashes(rendererRoot)

  const relayPort = await freePort()
  const relayOrigin = `http://127.0.0.1:${relayPort}`
  const dataDir = path.join(rootDir, 'relay-data')
  await mkdir(dataDir, { recursive: true })
  const relayErr: string[] = []
  const agentErr: string[] = []
  try {
    relayServer = spawn(relayBin, ['serve', '-addr', `127.0.0.1:${relayPort}`, '-public-url', relayOrigin, '-data-dir', dataDir, '-dev-http'], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    relayServer.stderr?.on('data', (chunk: Buffer | string) => { relayErr.push(String(chunk)) })
    await waitHttpOk(`${relayOrigin}/health`, 'relay /health')

    relayGateway = await startWebUiGateway({
      port: 0,
      token: bridgeToken,
      protocol: 'http',
      bind: 'loopback',
      ipv6: false,
      rendererRoot,
      uploadsDir: path.join(rootDir, 'relay-web-uploads'),
      tokenCookieName: 'ea_remote_k',
      clientCookieName: 'ea_remote_cid',
      principalForRequest: () => 'teacher',
      surface: 'remote-web',
      allowedOrigins: [relayOrigin],
      extraSecurityHeaders: remoteWebSecurityHeaders(inlineScriptHashes),
      externalBasePath,
    })

    relayAgent = spawn(relayBin, ['agent'], { cwd: rootDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    relayAgent.stderr?.on('data', (chunk: Buffer | string) => { agentErr.push(String(chunk)) })
    const pairingWaiters: Array<(payload: Record<string, unknown>) => void> = []
    let announceEnabled: (() => void) | undefined
    const enabled = new Promise<void>((resolve) => { announceEnabled = resolve })
    readLines(relayAgent, (line) => {
      try {
        const event = JSON.parse(line) as { type?: string; status?: { enabled?: boolean }; pairing?: Record<string, unknown> }
        if (event.type === 'status' && event.status?.enabled === true) announceEnabled?.()
        if (event.type === 'pairing' && event.pairing) pairingWaiters.shift()?.(event.pairing)
      } catch {}
    })
    relayAgent.stdin?.write(`${JSON.stringify({
      relayUrl: relayOrigin,
      gatewayUrl: `http://127.0.0.1:${relayGateway.port}`,
      bridgeToken,
      devicePrivateKey: privateKey,
      deviceName: 'probe-host',
      allowRelay: true,
    })}\n`)
    await withTimeout(enabled, 'agent registration')
    const pairing = await withTimeout(new Promise<Record<string, unknown>>((resolve) => {
      pairingWaiters.push(resolve)
      relayAgent!.stdin!.write(`${JSON.stringify({ type: 'pair.create', requestId: `probe-${Date.now()}` })}\n`)
    }), 'pairing payload')

    // 「手机」:独立 session 的真实浏览器,与 remote-access-probe 同一条配对路径(扫码 → 安全连接 → 进应用)。
    const phoneSession = session.fromPartition(`ea-webui-probe-relay-${process.pid}`)
    const statusCounts: Record<string, number> = {}
    const failedRequests: string[] = []
    const requestErrors: string[] = []
    let requestCount = 0
    const requestPath = (url: string) => {
      const pathname = new URL(url).pathname
      return pathname.startsWith(`${externalBasePath}/`) ? pathname.slice(externalBasePath.length) : pathname
    }
    phoneSession.webRequest.onCompleted((details) => {
      requestCount += 1
      statusCounts[String(details.statusCode)] = (statusCounts[String(details.statusCode)] ?? 0) + 1
      // 只把 HTTP 4xx/5xx 算失败;浏览器自己取消的请求另记(net::ERR_ABORTED 之类,页面跳转时常见)。
      if (details.statusCode >= 400) failedRequests.push(`${details.method} ${requestPath(details.url)} -> ${details.statusCode}`)
    })
    phoneSession.webRequest.onErrorOccurred((details) => {
      requestErrors.push(`${details.method} ${requestPath(details.url)} -> ${details.error}`)
    })
    // 中继自己的入口页(配对 / 恢复 / 申请)先在手机宽度下量一遍:这几页不在应用里,应用页面的扫描看不到它们。
    const entryPages = await probeRelayEntryPages(relayOrigin)

    relayWin = new BrowserWindow({
      width: 430,
      height: 860,
      show: false,
      webPreferences: { preload: undefined, contextIsolation: true, nodeIntegration: false, sandbox: true, session: phoneSession },
    })
    const consoleErrors: string[] = []
    relayWin.webContents.on('console-message', (event) => {
      if (isErrorLevel(event.level)) consoleErrors.push(String(event.message || '').slice(0, 300))
    })

    const encoded = Buffer.from(JSON.stringify(pairing), 'utf8').toString('base64url')
    const pairStartedAt = Date.now()
    await relayWin.loadURL(`${relayOrigin}/pair#${encoded}`)
    // 扫码进入:配对页读到链接里的载荷就自动配对,不需要点「安全连接」。
    await withTimeout((async () => {
      for (;;) {
        if (relayWin!.webContents.getURL().startsWith(`${relayOrigin}${externalBasePath}`)) return
        await sleep(20)
      }
    })(), 'pair redirect', 30_000)
    const pairedMs = Date.now() - pairStartedAt

    // 真应用页面经真隧道挂出来。挂在主进程这边轮询:一旦出现 429 就不再干等满一分钟——
    // 被限流截断后页面永远挂不出来,等下去只是白耗时间。
    const mountedIn = (target: BrowserWindow) => target.webContents.executeJavaScript(`(() => {
      const root = document.getElementById('root');
      return Boolean(root && root.childElementCount > 0);
    })()`).catch(() => false)
    const isMounted = () => mountedIn(relayWin!)
    let appMounted = false
    let lastThrottledAt = 0
    let seenThrottled = 0
    for (const deadline = Date.now() + 60_000; Date.now() < deadline; ) {
      appMounted = await isMounted()
      if (appMounted) break
      if ((statusCounts['429'] ?? 0) > seenThrottled) {
        seenThrottled = statusCounts['429'] ?? 0
        lastThrottledAt = Date.now()
      }
      if (lastThrottledAt && Date.now() - lastThrottledAt > 5_000) break
      await sleep(200)
    }
    const landedPath = new URL(relayWin.webContents.getURL()).pathname
    // 应用挂出来之后再走设置「连接中心」卡(只看结构,不依赖界面语言)。
    const ui = appMounted
      ? await withTimeout(
          relayWin.webContents.executeJavaScript(`(async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const until = async (probe, ms) => {
          for (const end = Date.now() + ms; Date.now() < end; ) {
            const value = probe();
            if (value) return value;
            await sleep(100);
          }
          return null;
        };
        const out = { landedPath: location.pathname, appMounted: true };
        // 手机宽度的窗口 (430px) 必须走紧凑外壳 (ADR 0015):底部标签栏在、桌面侧边栏不在
        out.shell = await until(() => (document.querySelector('[data-testid="compact-tabbar"]') ? 'compact' : (document.querySelector('aside nav') ? 'desktop' : null)), 30000);
        out.compactTabbar = Boolean(document.querySelector('[data-testid="compact-tabbar"]'));
        out.desktopSidebar = Boolean(document.querySelector('aside nav a[href="#/chat"]'));
        location.hash = '#/settings#connection';
        const card = await until(() => document.getElementById('connection'), 30000);
        out.settingsCard = Boolean(card);
        if (!card) return out;
        const toggle = () => card.querySelector(':scope > div > button[aria-expanded]');
        // 深链命中卡片 id 时 Section 会自己展开;没展开就点标题。
        if (!toggle() || toggle().getAttribute('aria-expanded') !== 'true') {
          if (toggle()) toggle().click();
        }
        const frame = await until(() => card.querySelector('iframe[title="dsh-im"]'), 30000);
        out.frameSrc = frame ? frame.getAttribute('src') : null;
        let rendered = false;
        let last = null;
        for (const end = Date.now() + 45000; Date.now() < end && !rendered; ) {
          try {
            const doc = frame ? frame.contentDocument : null;
            const root = doc ? doc.getElementById('root') : null;
            rendered = Boolean(doc && doc.readyState === 'complete' && root && root.childElementCount > 0);
            last = doc ? {
              contentType: doc.contentType,
              readyState: doc.readyState,
              rootChildren: root ? root.childElementCount : -1,
              text: ((doc.body && doc.body.textContent) || '').slice(0, 160),
            } : null;
          } catch (error) {
            rendered = false;
            last = { error: String(error) };
          }
          if (!rendered) await sleep(250);
        }
        out.panelRendered = rendered;
        out.frameDocument = last;
        const errorNode = card.querySelector('[data-testid="dsh-im-frame-error"]') || card.querySelector('[data-testid="dsh-im-error"]');
        out.frameError = errorNode ? errorNode.textContent : '';
        return out;
      })()`),
          'remote face via real relay: settings connection center',
          150_000,
        )
      : { landedPath, appMounted: false, settingsCard: false }
    await sleep(300)
    // 缓存与压缩的度量(batch279):一次页面加载里经中继的请求数、线上传输的字节、解码后的字节,
    // 以及带哈希的静态资源有多少直接来自浏览器缓存(transferSize 为 0 = 没走网络)。
    const measureLoad = async (target: BrowserWindow, label: string): Promise<Record<string, unknown>> =>
      withTimeout(
        target.webContents.executeJavaScript(`(async () => {
          const settle = async () => {
            await document.fonts.ready;
            await new Promise((resolve) => setTimeout(resolve, 1500));
            await document.fonts.ready;
          };
          await settle();
          const base = ${JSON.stringify(`${externalBasePath}/`)};
          const hashed = /^[/]assets[/][A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}[.][A-Za-z0-9]+$/;
          const out = { label: ${JSON.stringify(label)}, requests: 0, transferBytes: 0, encodedBytes: 0, decodedBytes: 0, assets: 0, assetHits: 0, assetTransferBytes: 0, assetDecodedBytes: 0 };
          for (const entry of performance.getEntriesByType('resource')) {
            const url = new URL(entry.name);
            if (!url.pathname.startsWith(base)) continue;
            out.requests += 1;
            out.transferBytes += entry.transferSize;
            out.encodedBytes += entry.encodedBodySize;
            out.decodedBytes += entry.decodedBodySize;
            if (!hashed.test(url.pathname.slice(base.length - 1))) continue;
            out.assets += 1;
            if (entry.transferSize === 0) out.assetHits += 1;
            out.assetTransferBytes += entry.transferSize;
            out.assetDecodedBytes += entry.decodedBodySize;
          }
          return out;
        })()`),
        `remote face via real relay: measuring the ${label} load`,
        60_000,
      ) as Promise<Record<string, unknown>>
    const firstLoad = await measureLoad(relayWin, 'first')
    const storedCookies = (await phoneSession.cookies.get({})).map((cookie) => `${cookie.name} (Path=${cookie.path})`)
    const result = {
      status: 'PASS' as const,
      externalBasePath,
      pairedMs,
      ui,
      requestCount,
      statusCounts: { ...statusCounts },
      failedRequests: failedRequests.slice(0, 20),
      requestErrors: requestErrors.slice(0, 10),
      integrity: null as Record<string, unknown> | null,
      cache: null as Record<string, unknown> | null,
      relaySessionCookie: storedCookies.some((item) => item.startsWith('ea-remote-session (')),
      storedAuthCookies: storedCookies.filter((item) => /^dsh-auth-/.test(item)),
      blockedMessages: consoleErrors.filter((message) => /Content Security Policy|frame-ancestors|X-Frame-Options/i.test(message)).slice(0, 10),
      consoleErrors: consoleErrors.slice(0, 10),
      entryPages,
    }
    assert.equal(entryPages.status, 'PASS', `relay entry pages at phone widths: ${JSON.stringify(entryPages)}`)
    assert.ok(String(ui.landedPath).startsWith(`${externalBasePath}/`), `phone did not land on the app through the relay: ${JSON.stringify(result)}`)
    assert.equal(result.relaySessionCookie, true, `relay session cookie missing after pairing: ${JSON.stringify(storedCookies)}`)
    assert.deepEqual(result.storedAuthCookies, [], `upstream login cookie leaked into the phone browser: ${JSON.stringify(storedCookies)}`)
    assert.deepEqual(result.blockedMessages, [], `browser blocked something on the remote face via the real relay: ${JSON.stringify(result.blockedMessages)}`)
    // 中继不再对带着有效会话 Cookie 的 /app/ 请求按来源限流(见 server/internal/relay/http.go 的 pairedAppRequest),
    // 一次页面加载几十个请求不会被截成 429。这里出现过 429 就是回归,如实判失败。
    const throttled = statusCounts['429'] ?? 0
    assert.equal(throttled, 0, `requests through the relay were rate limited (${throttled} of ${requestCount} got 429): ${JSON.stringify(result)}`)
    assert.equal(ui.appMounted, true, `remote app did not mount through the real relay: ${JSON.stringify(result)}`)
    assert.equal(ui.shell, 'compact', `phone-width window through the real relay must use the compact shell: ${JSON.stringify(result)}`)
    assert.equal(ui.compactTabbar, true, `compact tab bar missing through the real relay: ${JSON.stringify(result)}`)
    assert.equal(ui.desktopSidebar, false, `desktop sidebar rendered on the phone through the real relay: ${JSON.stringify(result)}`)
    assert.equal(ui.frameSrc, `${externalBasePath}/im/`, `settings connection center iframe src on the remote face: ${JSON.stringify(result)}`)
    assert.equal(ui.panelRendered, true, `remote connection center did not render through the real relay: ${JSON.stringify(result)}`)
    // 完整路径上不该有任何 4xx/5xx:429 在这里只可能来自中继的每设备并发上限(device busy),子资源被它挡掉面板就是残的。
    assert.deepEqual(result.failedRequests, [], `requests failed through the real relay: ${JSON.stringify(result)}`)
    // 再打开一次(同一枚会话 Cookie,新开一个窗口:对应手机隔一会儿从书签或历史再进):量带哈希的静态资源
    // 有多少直接来自浏览器缓存。不在原窗口里 loadURL:地址带 # 且与当前一模一样时,Chromium 当成同文档导航,
    // 页面根本不会重新加载。刷新会强制重新验证主文档,与「隔一会儿再打开」不是一回事,也不用。
    const reopenUrl = new URL(relayWin.webContents.getURL())
    reopenUrl.hash = ''
    reopenWin = new BrowserWindow({
      width: 430,
      height: 860,
      show: false,
      webPreferences: { preload: undefined, contextIsolation: true, nodeIntegration: false, sandbox: true, session: phoneSession },
    })
    await reopenWin.loadURL(reopenUrl.toString())
    let reopenMounted = false
    for (const deadline = Date.now() + 60_000; Date.now() < deadline; ) {
      reopenMounted = await mountedIn(reopenWin)
      if (reopenMounted) break
      await sleep(200)
    }
    const secondLoad = await measureLoad(reopenWin, 'second')
    reopenWin.destroy()
    reopenWin = undefined
    // 静态资源逐个经真中继取回,与磁盘文件按 SHA-256 比对:页面文件中继必须逐字节一致
    // (网关用分块编码发送静态文件,这里连带验它)。
    const assetNames = (await readdir(path.join(rendererRoot, 'assets'))).sort()
    const fetched = await withTimeout(
      relayWin.webContents.executeJavaScript(`(async () => {
        const out = { checked: 0, files: {}, errors: [], burst: {} };
        for (const name of ${JSON.stringify(assetNames)}) {
          try {
            const response = await fetch('assets/' + name, { cache: 'no-store' });
            const bytes = await response.arrayBuffer();
            if (response.status !== 200) { out.errors.push(name + ' -> ' + response.status); continue; }
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            out.files[name] = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('') + ':' + bytes.byteLength;
            out.checked += 1;
          } catch (error) { out.errors.push(name + ' -> ' + String(error)); }
        }
        const burstNames = ${JSON.stringify(assetNames.filter((name) => name.endsWith('.js')).slice(0, 24))};
        await Promise.all(burstNames.map(async (name) => {
          try {
            const response = await fetch('assets/' + name, { cache: 'no-store' });
            out.burst[String(response.status)] = (out.burst[String(response.status)] || 0) + 1;
            await response.arrayBuffer();
          } catch (error) { out.burst['error'] = (out.burst['error'] || 0) + 1; }
        }));
        return out;
      })()`),
      'remote face via real relay: asset integrity',
      240_000,
    ) as { checked: number; files: Record<string, string>; errors: string[]; burst: Record<string, number> }
    const mismatches: string[] = []
    for (const name of assetNames) {
      if (!fetched.files[name]) continue
      const expected = createHash('sha256').update(await readFile(path.join(rendererRoot, 'assets', name))).digest('hex')
      if (fetched.files[name].split(':')[0] !== expected) mismatches.push(name)
    }
    result.integrity = { checked: fetched.checked, total: assetNames.length, mismatches, errors: fetched.errors.slice(0, 10), burst: fetched.burst }
    // 浏览器对同一主机最多同时开 6 个连接,页面里那组突发碰不到中继的每设备并发上限(`AcquireVisitor`)。
    // 这里从主进程直接发 32 个并发(不受浏览器限制),验证提高后的上限确实放行——结果在下面断言。
    const sessionCookie = (await phoneSession.cookies.get({})).find((cookie) => cookie.name === 'ea-remote-session')
    // 响应头抽样:应用文档、一个脚本、一个字体。直接读原始头(fetch 会把同名的几份并成一行,数不出次数),
    // Accept-Encoding 与手机浏览器发的一致。
    const responseHeaders = (pathname: string): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const request = http.request(
          {
            host: '127.0.0.1',
            port: relayPort,
            path: `${externalBasePath}${pathname}`,
            headers: { cookie: `ea-remote-session=${sessionCookie?.value ?? ''}`, 'accept-encoding': 'gzip, deflate, br' },
          },
          (response) => {
            response.resume()
            response.on('end', () =>
              resolve({
                status: response.statusCode,
                cacheControl: response.headers['cache-control'],
                cacheControlCount: response.rawHeaders.filter((name, index) => index % 2 === 0 && name.toLowerCase() === 'cache-control').length,
                contentEncoding: response.headers['content-encoding'] ?? null,
                contentLength: response.headers['content-length'] ?? null,
                vary: response.headers.vary ?? null,
              }),
            )
            response.on('error', reject)
          },
        )
        request.on('error', reject)
        request.end()
      })
    const headerProbe: Record<string, Record<string, unknown>> = {
      document: await responseHeaders('/'),
    }
    const sampleScript = assetNames.find((name) => /^index-.*\.js$/.test(name)) ?? assetNames.find((name) => name.endsWith('.js')) ?? ''
    const sampleFont = assetNames.find((name) => name.endsWith('.woff2')) ?? ''
    if (sampleScript) headerProbe.script = await responseHeaders(`/assets/${sampleScript}`)
    if (sampleFont) headerProbe.font = await responseHeaders(`/assets/${sampleFont}`)
    result.cache = { firstLoad, secondLoad, headers: headerProbe }
    // 缓存与压缩(batch279)。改前这条路径上每个响应都是 no-store、不压缩:一次页面加载 92 个请求、线上 1.76 MB,
    // 再打开一次一个字节都省不下。现在:带哈希的静态资源可以让浏览器长期缓存(只进浏览器缓存、头只有一份),
    // 文本类按手机声明的编码压缩;应用文档照旧 no-store。
    const immutable = 'private, max-age=31536000, immutable'
    const load = (item: Record<string, unknown>) => item as { requests: number; transferBytes: number; assets: number; assetHits: number; assetTransferBytes: number; assetDecodedBytes: number }
    const first = load(firstLoad)
    const second = load(secondLoad)
    assert.equal(reopenMounted, true, `remote app did not mount when reopened through the real relay: ${JSON.stringify(result.cache)}`)
    assert.ok(first.assets > 0, `no hashed assets seen on the first load: ${JSON.stringify(result.cache)}`)
    assert.equal(first.assetHits, 0, `hashed assets were already cached before the first load: ${JSON.stringify(result.cache)}`)
    // 脚本与样式压缩后约为原来的三分之一;字体不压。整体留足余量,只防「又不压了」。
    assert.ok(
      first.assetTransferBytes * 10 < first.assetDecodedBytes * 6,
      `hashed assets were not compressed on the first load: ${JSON.stringify(result.cache)}`,
    )
    assert.ok(second.assets > 0, `no hashed assets seen on the second load: ${JSON.stringify(result.cache)}`)
    assert.equal(second.assetHits, second.assets, `hashed assets were re-downloaded when the app was reopened: ${JSON.stringify(result.cache)}`)
    assert.ok(
      second.transferBytes * 2 < first.transferBytes,
      `reopening the app still transferred more than half of a cold load: ${JSON.stringify(result.cache)}`,
    )
    for (const [name, want] of [['script', immutable], ['font', immutable], ['document', 'no-store']] as const) {
      const probe = headerProbe[name]
      if (!probe) continue
      assert.equal(probe.status, 200, `${name} through the relay: ${JSON.stringify(probe)}`)
      // 两份并列时浏览器按更严的那份执行,「可以长期缓存」就白给了:必须恰好一份
      assert.equal(probe.cacheControlCount, 1, `${name}: Cache-Control must appear exactly once: ${JSON.stringify(probe)}`)
      assert.equal(probe.cacheControl, want, `${name}: unexpected Cache-Control: ${JSON.stringify(probe)}`)
    }
    assert.equal(headerProbe.script?.contentEncoding, 'br', `script was not served compressed: ${JSON.stringify(headerProbe.script)}`)
    assert.equal(headerProbe.font?.contentEncoding, null, `font must not be compressed: ${JSON.stringify(headerProbe.font)}`)
    const burstTarget = assetNames.find((name) => /^vendor-react-.*\.js$/.test(name)) ?? assetNames[0]
    const burstFromNode: Record<string, number> = {}
    if (sessionCookie) {
      await Promise.all(Array.from({ length: 32 }, async () => {
        try {
          const response = await fetch(`${relayOrigin}${externalBasePath}/assets/${burstTarget}`, {
            headers: { cookie: `ea-remote-session=${sessionCookie.value}` },
          })
          await response.arrayBuffer()
          burstFromNode[String(response.status)] = (burstFromNode[String(response.status)] ?? 0) + 1
        } catch {
          burstFromNode.error = (burstFromNode.error ?? 0) + 1
        }
      }))
    }
    result.integrity.burstFromNode = burstFromNode
    // 浏览器对同一主机最多同时开 6 个连接,碰不到中继的每设备并发上限;主进程这边发 32 个并发也该全部放行
    // (上限已从 8 提到 128,429/503 在这里只会让手机首屏变残)。
    for (const [code, count] of Object.entries(burstFromNode)) {
      assert.equal(code, '200', `${count} of 32 concurrent requests through the relay came back ${code}: ${JSON.stringify(burstFromNode)}`)
    }
    // 静态资源经真中继逐字节一致,一个都不能少。
    const integrity = result.integrity as { checked: number; total: number; mismatches: string[]; errors: string[] }
    assert.deepEqual(integrity.errors, [], `static assets failed through the real relay: ${JSON.stringify(integrity)}`)
    assert.deepEqual(integrity.mismatches, [], `static assets came back different through the real relay: ${JSON.stringify(integrity)}`)
    assert.equal(integrity.checked, integrity.total, `static assets missing through the real relay: ${JSON.stringify(integrity)}`)
    return result
  } catch (error) {
    console.error(`${marker}: remote face via real relay failed: ${error instanceof Error ? error.stack || error.message : String(error)}`)
    if (relayErr.join('').trim()) console.error(`${marker}: relay stderr: ${relayErr.join('').slice(-1200)}`)
    if (agentErr.join('').trim()) console.error(`${marker}: agent stderr: ${agentErr.join('').slice(-1200)}`)
    throw error
  } finally {
    await stopRelayProcesses()
  }
}

async function assertPortClosed(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.setTimeout(2000)
    socket.once('connect', () => { socket.destroy(); reject(new Error(`${marker}: port ${port} still listening`)) })
    socket.once('timeout', () => { socket.destroy(); reject(new Error(`${marker}: port check timed out`)) })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolve()
      else reject(error)
    })
  })
}

async function cleanup(): Promise<void> {
  try { if (win && !win.isDestroyed()) win.destroy() } catch {}
  win = undefined
  try { if (phoneWin && !phoneWin.isDestroyed()) phoneWin.destroy() } catch {}
  phoneWin = undefined
  try { relayStandIn?.closeAllConnections() } catch {}
  try { if (relayStandIn) await new Promise<void>((resolve) => relayStandIn!.close(() => resolve())) } catch {}
  relayStandIn = undefined
  try { await remoteGateway?.close() } catch {}
  remoteGateway = undefined
  await stopRelayProcesses()
  try { await hostService?.stop() } catch {}
  try { stopDshImHost() } catch {}
  host = undefined
  try { await agentService?.shutdown() } catch {}
  agentService = undefined
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }).catch(() => {})
  if (probePort) {
    try { await assertPortClosed(probePort) }
    catch (error) { console.error(`${marker}: cleanup port check failed: ${String(error)}`) }
  }
}

app.on('window-all-closed', (event) => { event.preventDefault() })

app.whenReady().then(async () => {
  console.error(`${marker}: app ready`)
  try {
    const result = await withTimeout(run(), 'full probe', 600_000)
    writeSync(2, `${marker}_RESULT ${JSON.stringify(result)}\n`)
    app.exit(0)
  } catch (error) {
    console.error(`${marker}_FAIL ${error instanceof Error ? error.stack || error.message : String(error)}`)
    await cleanup()
    app.exit(1)
  }
})
