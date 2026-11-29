// =============================================================
// scripts/lib/im-panel-probe.mjs
// 连接中心面板的浏览器探针(batch222):用仓库里的 Electron 开一个隐藏窗口,经 CDP 打开
// dsh web 的地址,按 PANEL_STEPS 逐个点(初屏 / 手动接入 / 扫码 / 每个频道 / 设置页),
// 每步记 DOM 概况、页面文字、报错增量,并截图。最后由 judgePanel 判定。
//
// 为什么需要它:打包时官方界面包只留连接中心用得到的 9 个(scripts/lib/install-layout.mjs),
// 其余的行在宿主启动时停用。「面板还能不能用」只有真在浏览器里点一遍才知道 ——
// 启动门禁(batch221)量不出这一层:60 个界面包逐个拿掉它都照样绿。
//
// 用法(通常经 tests/main/dsh-dist-boot.test.ts,接在 npm run verify:dsh:boot 里):
//   node scripts/lib/im-panel-probe.mjs <url> <outDir>
// 契约:
//   - probeImPanel({ url, outDir, … }) → result(见下);Electron 起不来 / 连不上 CDP 直接抛;
//   - judgePanel(result) → { ok, problems }:面板出现、入口文字在、每一步都点得到、全程零报错;
//   - PANEL_STEPS / CHANNEL_LABELS:走的路径。面板改了入口文字,这里先红 —— 那是该重新看一眼的信号;
//   - PANEL_LANGUAGE:探针自己的浏览器语言,钉成中文(文案是中文的;见下);
//   - PROBE_VIEWPORT:探针自己的视口尺寸,经 CDP 钉死(见下);每一步都按可访问名称 / 可见文字点,
//     不按像素坐标 —— 面板的布局跟着窗口尺寸变。
// =============================================================

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MAIN_CJS = join(ROOT, 'scripts', 'lib', 'im-panel-probe-electron.cjs')

/**
 * 探针认的文案是中文的(CHANNEL_LABELS / REQUIRED_TEXT),所以探针自己的浏览器语言钉死为中文。
 * dsh 前端的界面语言跟着浏览器的 navigator.languages 走(dsh-client-locale:没有显式选择时按浏览器
 * 语言挑,挑不到回落英文)。发版流水线的 runner 是英文系统:面板渲染成 WeChat / Feishu,按中文文案
 * 去点的 18 步全部落空 —— 而本机是中文系统,这个依赖平时照不出来。门禁量的是「面板还能不能用」,
 * 不是「这台机器说什么语言」。
 */
export const PANEL_LANGUAGE = 'zh-CN'

/**
 * 探针页面的视口尺寸(CSS 像素),经 CDP 的设备度量覆盖钉死,不继承窗口与系统缩放。
 * 隐藏窗口能开多大跟着机器走:本机 1264×735,发版 runner 上比这窄 —— 设置页原先按固定坐标点,
 * 在 runner 上落到视口外(batch236)。现在步骤都不按坐标点了,视口仍然钉死:布局只取决于这一个值,
 * 截图在任意两台机器上可逐项对比。
 */
export const PROBE_VIEWPORT = Object.freeze({ width: 1280, height: 800 })

/** 起探针 Electron 的命令行:入口脚本、语言开关、调试端口、本次专属的用户目录。 */
export function electronArgs({ port, userDataDir }) {
  return [MAIN_CJS, `--lang=${PANEL_LANGUAGE}`, `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`]
}

/** 连接中心面板的频道入口(侧栏从上到下)。 */
export const CHANNEL_LABELS = [
  '微信',
  '飞书',
  '钉钉',
  '企业微信',
  'QQ',
  'Slack',
  'Telegram',
  'Discord',
  'WhatsApp',
  '企业微信应用',
  'iMessage',
  '邮箱',
  'Matrix',
  'AI Office',
]

/**
 * 探针走的路径。name 兼作截图文件名;clickText 按可见文字点最内层的元素,
 * clickLabel 按可访问名称(aria-label / title / 可见文字,整字相等)点按钮。
 */
export const PANEL_STEPS = [
  { name: 'initial' },
  { name: 'manual', clickText: '手动接入', minInputs: 2 },
  { name: 'scan', clickText: '扫码接入机器人' },
  ...CHANNEL_LABELS.map((label, i) => ({ name: `channel-${String(i).padStart(2, '0')}`, clickText: label })),
  { name: 'settings', clickLabel: '通用设置', minInputs: 1 },
]

/** 面板初屏必须出现的文字:入口两个 + 全部频道(说明频道栏完整渲染了)。 */
export const REQUIRED_TEXT = ['扫码接入机器人', '手动接入', ...CHANNEL_LABELS]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 仓库里那份 Electron 的可执行文件(node_modules/electron 的 path.txt)。 */
export function electronBinary() {
  const req = createRequire(import.meta.url)
  return req('electron')
}

/** 在页面里执行的小函数(经 toString 送到 Runtime.evaluate),不要引用模块作用域。 */
function pageState() {
  const q = (s) => document.querySelectorAll(s).length
  return JSON.stringify({
    title: document.title,
    dimPage: q('.dim-page'),
    dimLayout: q('.dim-layout'),
    dimRail: q('.dim-rail'),
    inputs: q('input'),
    buttons: q('button'),
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 2500),
  })
}

function clickText(text) {
  const els = [...document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="menuitem"], li, div, span')]
  const hit = els
    .filter((e) => (e.innerText || '').trim().startsWith(text) && e.getBoundingClientRect().width > 0)
    .sort((a, b) => a.innerText.length - b.innerText.length)
  const el = hit[0]
  if (!el) return 'NOT FOUND'
  el.click()
  return `clicked <${el.tagName.toLowerCase()}> "${el.innerText.trim().replace(/\s+/g, ' ').slice(0, 30)}"`
}

/** 按可访问名称点按钮:aria-label、title、可见文字三者之一与 label 整字相等;只点渲染出来的。 */
function clickLabel(label) {
  const els = [...document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="menuitem"]')]
  const nameOf = (e) =>
    [e.getAttribute('aria-label'), e.getAttribute('title'), e.innerText]
      .map((value) => (value || '').trim())
      .find((value) => value === label)
  const hit = els.filter((e) => nameOf(e) && e.getBoundingClientRect().width > 0)
  const el = hit[0]
  if (!el) return 'NOT FOUND'
  el.click()
  return `clicked <${el.tagName.toLowerCase()}> "${label}"`
}

/**
 * @param {{ url: string, outDir: string, waitMs?: number, electron?: string, env?: NodeJS.ProcessEnv }} options
 * @returns {Promise<Record<string, any>>} result: { steps, exceptions, consoleErrors, logErrors, httpErrors, failed, urls }
 */
export async function probeImPanel({ url, outDir, waitMs = 40_000, electron = electronBinary(), env = process.env }) {
  mkdirSync(outDir, { recursive: true })
  const port = 9300 + Math.floor(Math.random() * 600)
  const envForElectron = { ...env }
  delete envForElectron.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, electronArgs({ port, userDataDir: join(outDir, 'userdata') }), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...envForElectron, EA_PROBE_URL: url, EA_PROBE_OUT: outDir },
    windowsHide: true,
  })
  let output = ''
  child.stdout.on('data', (d) => (output += d))
  child.stderr.on('data', (d) => (output += d))
  try {
    const page = await waitForPage(port, child, () => output)
    return await drive(page.webSocketDebuggerUrl, outDir, waitMs)
  } finally {
    child.kill()
  }
}

async function waitForPage(port, child, output) {
  for (let i = 0; i < 150; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`)
      const targets = await res.json()
      const page = targets.find((t) => t.type === 'page')
      if (page) return page
    } catch {
      // DevTools 端口还没起来
    }
    if (child.exitCode !== null) throw new Error(`Electron 提前退出(code=${child.exitCode}):${output().slice(-800)}`)
    await sleep(200)
  }
  throw new Error(`Electron 的 DevTools 端口 30 秒内没起来:${output().slice(-800)}`)
}

async function drive(wsUrl, outDir, waitMs) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = (e) => reject(new Error(`CDP 连接失败 ${e.message ?? ''}`))
  })
  let seq = 0
  const pending = new Map()
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP 超时: ${method}`))
      }, 20_000)
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const events = { exceptions: [], consoleErrors: [], logErrors: [], failed: [], httpErrors: [], urls: [] }
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(`${msg.error.message} ${JSON.stringify(msg.error.data ?? '')}`))
      else p.resolve(msg.result)
      return
    }
    const p = msg.params ?? {}
    switch (msg.method) {
      case 'Runtime.exceptionThrown':
        events.exceptions.push(String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? '').slice(0, 700))
        break
      case 'Runtime.consoleAPICalled': {
        if (p.type !== 'error') break
        events.consoleErrors.push(
          (p.args ?? [])
            .map((a) => a.value ?? a.description ?? '')
            .join(' ')
            .slice(0, 700),
        )
        break
      }
      case 'Log.entryAdded':
        if (p.entry?.level === 'error') events.logErrors.push(`${p.entry.text} ${p.entry.url ?? ''}`.slice(0, 500))
        break
      case 'Network.responseReceived': {
        const u = p.response.url
        try {
          events.urls.push(`${p.response.status} ${new URL(u).pathname}`)
        } catch {
          events.urls.push(`${p.response.status} ${u.slice(0, 120)}`)
        }
        if (p.response.status >= 400) events.httpErrors.push(`${p.response.status} ${u.slice(0, 200)}`)
        break
      }
      case 'Network.loadingFailed':
        events.failed.push(`${p.errorText} ${p.type ?? ''}`)
        break
    }
  }
  for (const domain of ['Runtime', 'Log', 'Network', 'Page']) await send(`${domain}.enable`)
  // 视口由探针钉死:布局不跟着 runner 的窗口尺寸与系统缩放变
  await send('Emulation.setDeviceMetricsOverride', { ...PROBE_VIEWPORT, deviceScaleFactor: 1, mobile: false })

  const evaluate = async (fn, ...args) => {
    const r = await send('Runtime.evaluate', {
      expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`,
      returnByValue: true,
    })
    if (r.exceptionDetails) {
      throw new Error(`页面里执行失败: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    }
    return r.result.value
  }
  // 截图走主进程的 capturePage(隐藏窗口也算可见):放一个 capture.request,Electron 那头写出 PNG 与完成标记
  const shot = async (name) => {
    const png = join(outDir, `panel-${name}.png`)
    const done = join(outDir, `capture-done-${name}`)
    rmSync(png, { force: true })
    rmSync(done, { force: true })
    writeFileSync(join(outDir, 'capture.request'), JSON.stringify({ name }))
    for (let i = 0; i < 100 && !existsSync(done); i++) await sleep(200)
    return existsSync(png)
  }

  // 等面板出现(最多 waitMs),出现后再稳 3 秒让首屏的请求都落定
  const started = Date.now()
  while (Date.now() - started < waitMs) {
    await sleep(500)
    try {
      if (JSON.parse(await evaluate(pageState)).dimPage > 0 && Date.now() - started > 6000) break
    } catch {
      // 页面在导航中,下一轮再看
    }
  }
  await sleep(3000)

  const errorCount = () =>
    events.exceptions.length + events.consoleErrors.length + events.logErrors.length + events.httpErrors.length + events.failed.length
  const allErrors = () => [...events.exceptions, ...events.consoleErrors, ...events.logErrors, ...events.httpErrors, ...events.failed]
  const steps = []
  for (const step of PANEL_STEPS) {
    const before = errorCount()
    let action = ''
    try {
      if (step.clickText) action = await evaluate(clickText, step.clickText)
      if (step.clickLabel) action = await evaluate(clickLabel, step.clickLabel)
    } catch (e) {
      action = `ACTION FAILED: ${e.message}`
    }
    await sleep(step.clickText || step.clickLabel ? 2500 : 300)
    let state = null
    try {
      state = JSON.parse(await evaluate(pageState))
    } catch (e) {
      state = { error: e.message }
    }
    const screenshot = await shot(step.name)
    steps.push({ name: step.name, action, errorsAfter: errorCount() - before, newErrors: allErrors().slice(before).slice(0, 5), screenshot, state })
  }
  try {
    ws.close()
  } catch {
    // 已断开
  }
  return { ...events, steps, elapsedMs: Date.now() - started }
}

/**
 * 判定。返回的问题按严重程度排:没出现面板 → 入口文字缺 → 某步点不到 → 某步缺输入框 → 报错。
 * @param {Record<string, any>} result probeImPanel 的返回
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function judgePanel(result) {
  const problems = []
  const steps = result?.steps ?? []
  const first = steps.find((s) => s.name === 'initial')
  if (!first) return { ok: false, problems: ['没有 initial 这一步的结果'] }
  const text = String(first.state?.text ?? '')
  if (!(first.state?.dimPage > 0)) problems.push(`面板没有渲染出来(dim-page=${first.state?.dimPage ?? '?'})`)
  for (const needle of REQUIRED_TEXT) {
    const compact = needle.replace(/\s+/g, '')
    if (!text.replace(/\s+/g, '').includes(compact)) problems.push(`初屏文字里没有「${needle}」`)
  }
  // 每步的要求(输入框数)以 PANEL_STEPS 为准,结果里只带量到的东西
  const required = new Map(PANEL_STEPS.map((step) => [step.name, step]))
  for (const step of steps) {
    if (step.action === 'NOT FOUND') problems.push(`「${step.name}」这一步找不到可点的元素`)
    if (step.action.startsWith('ACTION FAILED')) problems.push(`「${step.name}」这一步点击失败:${step.action}`)
    const minInputs = required.get(step.name)?.minInputs ?? 0
    if (minInputs > 0 && !(step.state?.inputs >= minInputs)) {
      problems.push(`「${step.name}」这一步应有至少 ${minInputs} 个输入框,实际 ${step.state?.inputs ?? '?'}`)
    }
    if (step.errorsAfter > 0) {
      problems.push(`「${step.name}」这一步之后出现 ${step.errorsAfter} 条报错:${(step.newErrors ?? []).map(String).join(' | ').slice(0, 600)}`)
    }
    if (!step.screenshot) problems.push(`「${step.name}」这一步没截到图`)
  }
  const total =
    (result.exceptions ?? []).length +
    (result.consoleErrors ?? []).length +
    (result.logErrors ?? []).length +
    (result.httpErrors ?? []).length +
    (result.failed ?? []).length
  if (total > 0 && problems.length === 0) problems.push(`全程出现 ${total} 条报错`)
  return { ok: problems.length === 0, problems }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [url, outDir] = process.argv.slice(2)
  if (!url || !outDir) {
    console.error('用法: node scripts/lib/im-panel-probe.mjs <url> <outDir>')
    process.exit(2)
  }
  probeImPanel({ url, outDir: resolve(outDir) })
    .then((result) => {
      const verdict = judgePanel(result)
      writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 2))
      console.log(verdict.ok ? '面板探针通过' : `面板探针失败:\n  ${verdict.problems.join('\n  ')}`)
      process.exit(verdict.ok ? 0 : 1)
    })
    .catch((e) => {
      console.error(`面板探针没能跑起来:${e.stack || e}`)
      process.exit(1)
    })
}
