// =============================================================
// batch 221 / 222 — 打包产物的 dsh 启动门禁(默认跳过)
//
// 缺陷形态:`verify:dsh --dist` 此前只跑 `dsh --version` 与「原生插件能不能加载」。而「显示层必去」
// 的瘦身(docs/DSH_CORE_RUNTIME.md §3.2:官方界面包按模式只留连接中心用得到的 9 个,其余的行在宿主
// 启动时停用)动的是 web 宿主与 sdk profile 真正用到的包:版本号对、插件能加载,都证明不了面板起得来、
// 更证明不了面板还能用 —— 只有照教师机的首启流程真拉起一次、在真实浏览器里点一遍才知道。
//
// 契约(与 app-lifecycle / dsh-im-handlers 的生产装配同一条路):
//   - 用生产的 ensureExtractedArchive 把 dsh-runtime.zip / dsh-im.zip 解到临时目录(校验和、标记文件都在);
//   - sdk profile:用随包 Node 起一个子进程,从解压后的 dsh-sdk-client 走 initialize 握手
//     (只握手、不发 prompt,不产生 token 消耗),serverInfo 的版本 = 归档里 dsh 的版本;
//   - IM web 宿主:生产的 DshImWebHost(随包 Node、解压后的 dsh 与 dsh-im、随包的 eaa-tools、运行时清单)
//     open() 拿到带 token 的 127.0.0.1 地址,然后 stop();
//   - 连接中心面板(batch222):仓库里的 Electron 开隐藏窗口打开这个地址,按 scripts/lib/im-panel-probe.mjs
//     的路径逐个点(初屏 / 手动接入 / 扫码 / 每个频道 / 设置页),页面文字与零报错由 judgePanel 判定。
//
// 跑法: EA_DSH_DIST=release/win-unpacked npx vitest run tests/main/dsh-dist-boot.test.ts
//   或   npm run verify:dsh:boot -- release/win-unpacked
//   要留着截图看: EA_PANEL_PROBE_OUT=<目录> npm run verify:dsh:boot -- release/win-unpacked
//
// 边界(变异验证:逐个拿掉解压后闭包里的包再跑前两步):红的只有 7 个 —— dsh-app-boot、dsh-sdk-app、
// dsh-sdk-client、dsh-sdk-jsonrpc-server、dsh-sdk-protocol(握手失败),dsh-web-app、dsh-web-frontend
// (宿主起不来);60 个 dsh-client-ui-* 逐个拿掉前两步都照样绿(它们只在界面的具体功能里才加载)。
// 所以前两步证明的是「两个 profile 起得来」;界面那一层由第三步(面板探针)盖住 —— 它也只能盖住
// 走到的路径,改了面板的入口文字要先更新 PANEL_STEPS。
// =============================================================

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { judgePanel, probeImPanel } from '../../scripts/lib/im-panel-probe.mjs'
import { childEnv } from '../../scripts/lib/test-private-tmp.mjs'
import { ensureExtractedArchive, dshRuntimeBin, dshSdkEntry } from '../../src/main/services/dsh/bundled-archive'
import { DshImWebHost } from '../../src/main/services/dsh/im-host'
import { tempDir } from './helpers/temp-dir'

// 子进程的 cwd 各不相同:相对路径给的产物目录必须先变成绝对路径,否则随包 Node 用相对路径拉不起来
const DIST = resolve(process.env.EA_DSH_DIST ?? '.')
const RESOURCES = join(DIST, 'resources')
const bundledNode = join(RESOURCES, 'dsh-node', process.platform === 'win32' ? 'node.exe' : 'node')
const runtimeManifest = join(RESOURCES, 'config', 'dsh-runtime.json')
const required = [
  bundledNode,
  runtimeManifest,
  join(RESOURCES, 'config', 'dsh-im.json'),
  join(RESOURCES, 'dsh-runtime', 'dsh-runtime.zip'),
  join(RESOURCES, 'dsh-im', 'dsh-im.zip'),
  join(RESOURCES, 'eaa-tools'),
]
const ready = process.env.EA_DSH_DIST !== undefined && process.env.EA_DSH_DIST !== '' && required.every((path) => existsSync(path))
const skipWhy =
  process.env.EA_DSH_DIST === undefined || process.env.EA_DSH_DIST === ''
    ? '未设 EA_DSH_DIST=<win-unpacked 目录>'
    : `产物不完整,缺:${required.filter((path) => !existsSync(path)).join(', ')}`

// 标题里带上跳过的原因:报告里看到「↓」时不用再去猜是没给产物目录,还是产物缺东西
const title = ready ? `打包产物的 dsh 启动门禁:${DIST}` : `打包产物的 dsh 启动门禁(跳过:${skipWhy})`

/** 与 sdk-integration 冒烟同形:普通 Node 上下文里动态 import ESM-only 的 SDK,握手后关掉 */
const DRIVER = `
const { pathToFileURL } = require('node:url')
const [sdkEntry, dshBin, dshHome, cwd] = process.argv.slice(2)
const dynamicImport = new Function('specifier', 'return import(specifier)')
dynamicImport(pathToFileURL(sdkEntry).href)
  .then(async (mod) => {
    const client = new mod.HarnessClient({ dshBin, dshHome, processCwd: cwd })
    const res = await client.initialize({ cwd, provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    process.stdout.write(JSON.stringify(res.serverInfo))
    await client.close().catch(() => {})
  })
  .catch((err) => {
    process.stderr.write(String((err && err.stack) || err))
    process.exitCode = 1
  })
`

describe.skipIf(!ready)(title, () => {
  // 整组共用:解压一次要几十秒。
  // 目录在 beforeAll 里建,不写在 describe 顶层:整组被跳过时 describe 体照常执行(收集阶段),而一个用例都
  // 没跑的文件不执行任何钩子 —— 顶层建的目录整个一轮都没人删,只能等整轮结束按登记簿补删
  let work = ''
  // dsh 子进程(sdk 与 web)会往 os.tmpdir() 下建 dsh-spill-* / dsh-acl-skill-*(vendor 的代码,不归测试清):
  // 把它们的临时目录指到本次专属的目录,随 work 一起删
  let childTmp = ''
  const childEnvForDsh = (): Record<string, string> => childEnv(process.env, childTmp)
  let runtimeRoot = ''
  let imRoot = ''

  beforeAll(async () => {
    work = tempDir('ea-dsh-dist-boot-', { scope: 'file' })
    childTmp = tempDir('ea-dsh-dist-boot-tmp-', { scope: 'file' })
    const bundles = join(work, 'dsh-bundles')
    const runtime = await ensureExtractedArchive({
      manifestPath: runtimeManifest,
      zipDir: join(RESOURCES, 'dsh-runtime'),
      destDir: join(bundles, 'dsh-runtime'),
      marker: join('node_modules', '@deepseek-ai', 'dsh-scope', 'package.json'),
    })
    expect(runtime.ok, runtime.ok ? '' : runtime.error).toBe(true)
    const im = await ensureExtractedArchive({
      manifestPath: join(RESOURCES, 'config', 'dsh-im.json'),
      zipDir: join(RESOURCES, 'dsh-im'),
      destDir: join(bundles, 'dsh-im'),
      marker: join('node_modules', 'qrcode', 'package.json'),
    })
    expect(im.ok, im.ok ? '' : im.error).toBe(true)
    if (runtime.ok) runtimeRoot = runtime.root
    if (im.ok) imRoot = im.root
  }, 300_000)

  /** 与生产(dsh-im-handlers.getHost)同一组入参:随包 Node、解压后的两份归档、随包工具、运行时清单 */
  const webHost = (): DshImWebHost =>
    new DshImWebHost({
      home: join(work, 'dsh-web-home'),
      dshBin: dshRuntimeBin(runtimeRoot)!,
      imDir: imRoot,
      toolsDir: join(RESOURCES, 'eaa-tools'),
      execPath: bundledNode,
      electronAsNode: false,
      env: childEnvForDsh(),
      runtimeManifestPath: runtimeManifest,
    })

  it('随包 Node + 解压后的运行时闭包:sdk profile 完成 initialize 握手', () => {
    const dshBin = dshRuntimeBin(runtimeRoot)
    const sdkEntry = dshSdkEntry(runtimeRoot)
    expect(dshBin, '解压后的运行时闭包里有 dsh 入口').toBeTruthy()
    expect(sdkEntry, '解压后的运行时闭包里有 dsh-sdk-client').toBeTruthy()
    const driver = join(work, 'sdk-boot.cjs')
    writeFileSync(driver, DRIVER)
    // 与生产一致:子进程的 cwd 与 DSH_HOME 都是已存在的目录(生产是 userData 与其下的 profile 目录)。
    // 目录不存在时 Node 报的是「spawn <可执行文件> ENOENT」,看着像随包 Node 丢了,其实是 cwd
    const sdkHome = join(work, 'dsh-sdk-home')
    const sdkCwd = join(work, 'sdk-cwd')
    mkdirSync(sdkHome, { recursive: true })
    mkdirSync(sdkCwd, { recursive: true })
    const run = spawnSync(bundledNode, [driver, sdkEntry!, dshBin!, sdkHome, sdkCwd], {
      encoding: 'utf8',
      timeout: 170_000,
      env: childEnvForDsh(),
    })
    expect(run.status, `stderr: ${run.stderr.slice(-1500)}`).toBe(0)
    // serverInfo 报的是 SDK 协议服务端的版本,不是 dsh 包的版本
    const serverInfo = JSON.parse(run.stdout.trim()) as { name: string; version: string }
    expect(serverInfo.name).toBe('deepseek-harness-sdk-runtime')
    expect(typeof serverInfo.version).toBe('string')
    // 归档里的 dsh 必须就是仓库钉的那个版本:产物得和它由之构建的源码对得上
    const versionOf = (packageJson: string): string =>
      (JSON.parse(readFileSync(packageJson, 'utf8')) as { version: string }).version
    expect(versionOf(join(runtimeRoot, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))).toBe(
      versionOf(join(import.meta.dirname, '..', '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')),
    )
  }, 180_000)

  it('随包 Node + 解压后的 dsh 与 dsh-im:IM web 宿主打印带 token 的本机地址,根页面取得到', async () => {
    const host = webHost()
    try {
      const result = await host.open()
      expect(result.ok, result.error ?? '').toBe(true)
      expect(result.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=/)
      // 打印了地址只说明宿主起来了;连接中心的页面要真的能加载 —— 照浏览器的做法走一遍:
      // 带 token 的根地址 → 303 并种下签名 cookie(Node 的 fetch 不带 cookie 罐,得手动接)→ 带 cookie 取根页面
      const exchange = await fetch(result.url!, { redirect: 'manual' })
      expect(exchange.status, `GET ${result.url} → ${exchange.status}`).toBe(303)
      const cookie = exchange.headers.getSetCookie()[0]?.split(';')[0]
      expect(cookie, 'token 换到了会话 cookie').toBeTruthy()
      const page = await fetch(new URL('./', result.url!), { headers: { cookie: cookie! } })
      expect(page.status, `GET ./ (带 cookie) → ${page.status}`).toBe(200)
      expect(page.headers.get('content-type') ?? '').toContain('text/html')
      expect(await page.text()).toMatch(/<html[\s>]/i)
    } finally {
      host.stop()
    }
  }, 240_000)

  it('连接中心面板在真实浏览器里按路径点一遍:入口、手动接入、每个频道、设置页,全程零报错', async () => {
    const host = webHost()
    try {
      const result = await host.open()
      expect(result.ok, result.error ?? '').toBe(true)
      // 探针是仓库里的 Electron(不是随包 Node):不能带 ELECTRON_RUN_AS_NODE;临时目录仍指到本次专属的目录
      const probeEnv = { ...childEnv(process.env, childTmp) }
      delete probeEnv.ELECTRON_RUN_AS_NODE
      const outDir = process.env.EA_PANEL_PROBE_OUT ? resolve(process.env.EA_PANEL_PROBE_OUT) : join(childTmp, 'panel-probe')
      const probe = await probeImPanel({ url: result.url!, outDir, env: probeEnv })
      // 明细落盘:截图之外的每步文字、报错、请求路径,便于与另一次跑的结果逐项对比
      writeFileSync(join(outDir, 'result.json'), JSON.stringify(probe, null, 2))
      const verdict = judgePanel(probe)
      // 失败时把每一步点到了什么、页面上有什么文字一并带出来;截图与 electron.log 在 outDir 下
      const digest = probe.steps.map((s) => `${s.name}: ${s.action} | ${(s.state?.text ?? s.state?.error ?? '').slice(0, 160)}`)
      expect(
        verdict.problems,
        `${verdict.problems.join('\n')}\n\n截图与明细:${outDir}\n${digest.join('\n')}`,
      ).toEqual([])
    } finally {
      host.stop()
    }
  }, 600_000)
})
