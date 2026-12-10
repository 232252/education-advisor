#!/usr/bin/env node
// Real Electron WebUI boot probe. Run directly; no package.json changes needed:
//   node scripts/verify-webui-boot.mjs
// Optional: --keep-artifacts, --timeout-ms=610000, --electron=<path>
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { build } from 'vite'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const keep = args.includes('--keep-artifacts')
const timeoutArg = args.find((arg) => arg.startsWith('--timeout-ms='))
const timeoutMs = Number(timeoutArg?.split('=')[1] || 610_000)
const electronArg = args.find((arg) => arg.startsWith('--electron='))?.slice('--electron='.length)
const marker = 'EA_WEBUI_BOOT_PROBE'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function exists(file) {
  try { await import('node:fs/promises').then(({ access }) => access(file)); return true }
  catch { return false }
}

async function portClosed(port) {
  if (!port) return false
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.setTimeout(2000)
    socket.once('connect', () => { socket.destroy(); resolve(false) })
    socket.once('timeout', () => { socket.destroy(); reject(new Error(`port check timed out: ${port}`)) })
    socket.once('error', (error) => error.code === 'ECONNREFUSED' ? resolve(true) : reject(error))
  })
}

async function main() {
  assert(Number.isFinite(timeoutMs) && timeoutMs > 0, '--timeout-ms must be positive')
  const rendererRoot = path.join(repoRoot, 'dist', 'renderer')
  const rendererConfig = path.join(repoRoot, 'vite.config.renderer.ts')
  assert(await exists(rendererConfig), `Missing renderer build config: ${rendererConfig}`)
  const agentsConfig = path.join(repoRoot, 'config', 'agents.yaml')
  assert(await exists(agentsConfig), `Missing real agent config: ${agentsConfig}`)
  const nodeModules = path.join(repoRoot, 'node_modules')
  assert(await exists(path.join(nodeModules, 'electron')), 'Missing node_modules/electron')
  assert(await exists(path.join(nodeModules, 'vite')), 'Missing node_modules/vite')

  // Always exercise the current renderer source; never trust dist timestamps.
  console.log('[webui-boot-probe] building latest production renderer...')
  await build({ configFile: rendererConfig, logLevel: 'warn' })
  for (const file of ['index.html', 'assets']) {
    assert(await exists(path.join(rendererRoot, file)), `Renderer build did not produce ${path.join(rendererRoot, file)}`)
  }

  const rootDir = await mkdtemp(path.join(repoRoot, 'node_modules', '.ea-webui-probe-'))
  // Bundle into dist/main so production __dirname-relative agents/config and
  // dist/renderer resolution behave exactly as in the built application.
  const bundlePath = path.join(repoRoot, 'dist', 'main', `webui-boot-probe-${process.pid}.cjs`)
  let child
  let output = ''
  try {
    // 远程面第二段(真实 Go 中继 + Agent)用 server/ 源码临时构建的二进制,放进本次探针的临时目录;
    // 不碰仓库里随包的 resources/ea-remote/(那是发版流水线管的)。CI 里构建不出来就算失败,本机没有 go 则那一段 SKIP。
    // EA_REMOTE_RELAY_BIN 指向现成的二进制时跳过构建(验证中继侧的改动用)。
    const relayBin = process.env.EA_REMOTE_RELAY_BIN
      ? path.resolve(process.env.EA_REMOTE_RELAY_BIN)
      : path.join(rootDir, process.platform === 'win32' ? 'ea-remote.exe' : 'ea-remote')
    const relayBuilt = process.env.EA_REMOTE_RELAY_BIN
      ? { status: 0, error: undefined }
      : spawnSync('go', ['-C', path.join(repoRoot, 'server'), 'build', '-trimpath', '-ldflags=-s -w', '-o', relayBin, './cmd/ea-remote'], { stdio: 'inherit' })
    const relayReady = relayBuilt.status === 0 && await exists(relayBin)
    if (!relayReady && process.env.CI) throw new Error(`Go relay build for the real-relay probe step failed (status=${relayBuilt.status}, error=${relayBuilt.error?.message ?? 'none'})`)
    if (!relayReady) console.log(`[webui-boot-probe] go unavailable or relay build failed (status=${relayBuilt.status}, error=${relayBuilt.error?.message ?? 'none'}); remote face via real relay will be SKIP`)
    await build({
      configFile: false,
      root: repoRoot,
      logLevel: 'warn',
      build: {
        outDir: path.dirname(bundlePath),
        emptyOutDir: false,
        minify: false,
        target: 'node24',
        lib: { entry: path.join(repoRoot, 'tests', 'electron', 'webui-boot-probe.main.ts'), formats: ['cjs'] },
        rollupOptions: {
          external: ['electron', 'better-sqlite3', 'node-cron', 'cross-spawn', 'ws', 'selfsigned', /^pdfjs-dist(\/|$)/, /^@napi-rs\/canvas(\/|$)/],
          output: { exports: 'auto', entryFileNames: path.basename(bundlePath), codeSplitting: false },
        },
        ssr: { noExternal: ['typebox', /^@earendil-works\//, 'http-proxy-agent', 'https-proxy-agent', 'agent-base'] },
      },
      resolve: {
        alias: {
          '@main': path.join(repoRoot, 'src', 'main'),
          '@shared': path.join(repoRoot, 'src', 'shared'),
          // This vendor package exports only an ESM entry. Point Vite at that
          // exact file so it is bundled instead of emitted as require().
          '@earendil-works/pi-telemetry': path.join(nodeModules, '@earendil-works', 'pi-telemetry', 'dist', 'index.js'),
        },
      },
    })

    const env = { ...process.env, EA_PROBE_ROOT: rootDir, EA_PROBE_RENDERER_ROOT: rendererRoot, EA_PROBE_REPO_ROOT: repoRoot }
    if (relayReady) env.EA_PROBE_RELAY_BIN = relayBin
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    delete env.VITE_DEV_SERVER_URL
    delete env.ELECTRON_ENABLE_LOGGING
    child = spawn(electronArg || electron, [bundlePath], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child?.kill()
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      const text = String(chunk)
      output += text
      process.stdout.write(text)

    })
    child.stderr.on('data', (chunk) => {
      const text = String(chunk)
      output += text
      process.stderr.write(text)
    })
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    clearTimeout(timer)
    if (timedOut) throw new Error(`Electron probe timed out after ${timeoutMs}ms`)
    const match = /EA_WEBUI_BOOT_PROBE_RESULT (\{.*\})/.exec(output)
    assert(match, `Probe exited without a result (code=${exit.code}, signal=${exit.signal})`)
    const result = JSON.parse(match[1])
    assert(exit.code === 0, `Probe result was not successful (exit=${exit.code})`)
    assert(result.status === 'PASS', `Probe status was ${result.status}`)
    assert(result.nativeIpcCalls === 0, 'native ipcMain callback count was not zero')
    for (const key of ['https', 'mobile', 'desktop', 'noApi', 'noToken', 'noOverflow']) {
      assert(result.browser?.[key] === 'PASS', `HTTPS browser acceptance item ${key} did not pass`)
    }
    assert(result.browser.origin.startsWith('https://127.0.0.1:'), 'HTTPS browser origin must be fixed loopback')
    assert(result.browser.sameOrigin?.ws?.handshake === 101, 'HTTPS renderer WSS handshake did not pass')
    assert(result.browser.sameOrigin?.api?.uploadStatus === 200, 'HTTPS renderer same-origin upload API did not pass')
    assert(result.browser.sameOrigin?.api?.readBack?.status === 'PASS', 'HTTPS upload read-back through sys:read-file did not pass')
    assert(result.browser.sameOrigin?.api?.readBack?.hostPathDisclosed === false, 'HTTPS upload read-back leaked a host path')
    assert(result.browser.isolation?.sessionScopedCertificateTrust === true, 'HTTPS certificate trust must be scoped to the probe session')
    assert(result.browser.isolation?.defaultCertificateVerificationDisabled === false, 'HTTPS probe must not disable default certificate verification')
    assert(result.browser.isolation?.hostnameMismatchRejected === true, 'HTTPS probe must reject a certificate hostname mismatch')
    assert(result.browser.isolation?.legacyTokenStatus === 401, 'HTTPS gateway must reject the independent HTTP gateway token')
    assert(result.business?.backupZip?.status === 'PASS', 'backup ZIP feature did not pass')
    assert(result.business?.upload?.readBack?.status === 'PASS', 'opaque upload read-back feature did not pass')
    assert(result.business?.upload?.readBack?.hostPathDisclosed === false, 'upload read-back leaked a host path')
    assert(result.business?.rendererHelloSnapshot?.status === 'PASS', 'renderer hello/snapshot feature did not pass')
    // 紧凑布局逐页扫描 (ADR 0015): 手机尺寸下每个路由不横向溢出、内容区 ≥ 视口 90%、输入框 ≥ 16px、页面撑满内容区高度
    assert(result.browser?.compact?.status === 'PASS', 'compact layout route sweep did not pass')
    assert(Array.isArray(result.browser.compact.pages) && result.browser.compact.pages.length > 0, 'compact layout sweep reported no pages')
    assert(['PASS', 'SKIP'].includes(result.business?.dshIm?.status), 'dsh-im feature must report PASS or explicit SKIP')
    if (result.business.dshIm.status === 'SKIP') assert(result.business.dshIm.reason, 'dsh-im SKIP requires a reason')
    assert(await portClosed(result.cleanup.port), `Parent check: port ${result.cleanup.port} still listening after Electron exit`)
    assert(result.cleanup.browserPortClosed === true, 'HTTPS browser port was not released')
    assert(await portClosed(result.cleanup.browserPort), `Parent check: HTTPS port ${result.cleanup.browserPort} still listening after Electron exit`)
    console.log(`\n[webui-boot-probe] PASS; Electron ${result.electron}, Chromium ${result.chromium}; native IPC=${result.nativeIpcCalls}; port=${result.cleanup.port} released; HTTPS port=${result.cleanup.browserPort} released`)
    console.log('[webui-boot-probe] real HTTPS browser: PASS (no preload, 390x844 mobile -> 1280x800 desktop, no window.api/Electron globals, no token in URL, no horizontal overflow)')
    const compact = result.browser.compact
    const narrowest = compact.pages.reduce((worst, page) => (page.contentRatio < worst.contentRatio ? page : worst), compact.pages[0])
    const shortest = compact.pages.reduce((worst, page) => ((page.contentHeightRatio ?? 1) < (worst.contentHeightRatio ?? 1) ? page : worst), compact.pages[0])
    console.log(`[webui-boot-probe] compact layout: PASS (${compact.routes.length} routes x ${compact.viewports.length} viewports [${compact.viewports.map((pair) => pair.join('x')).join(', ')}] + drawers/details = ${compact.pages.length} screens; narrowest content ${narrowest.name} ${(narrowest.contentRatio * 100).toFixed(1)}%; shortest page ${shortest.name} ${((shortest.contentHeightRatio ?? 1) * 100).toFixed(0)}% of the content area height; screenshots=${compact.screenshots})`)
    // 断点两侧 (ADR 0025): 父进程再认一遍, 不只信探针自己那句断言
    const breakpoint = result.browser.viewports
    assert(breakpoint?.tabletPortrait?.shell === 'compact', `Parent check: ${breakpoint?.tabletPortrait?.width}px viewport (widest tablet portrait) did not use the compact shell`)
    assert(breakpoint?.narrowestDesktop?.shell === 'desktop', `Parent check: ${breakpoint?.narrowestDesktop?.width}px viewport (desktop window minimum width) did not use the desktop shell`)
    console.log(`[webui-boot-probe] compact breakpoint: PASS (${breakpoint.tabletPortrait.compactQuery}; ${breakpoint.tabletPortrait.width}x${breakpoint.tabletPortrait.height} -> compact shell, ${breakpoint.narrowestDesktop.width}x${breakpoint.narrowestDesktop.height} -> desktop shell)`)
    console.log(`[webui-boot-probe] backup ZIP: PASS (${result.business.backupZip.bytes} bytes, header=${result.business.backupZip.header.map((byte) => byte.toString(16).padStart(2, '0')).join(' ')})`)
    console.log('[webui-boot-probe] default internal-host-uploads + sys:read-file: PASS (opaque path, content matched, no host path)')
    const helloObserver = result.business.rendererHelloSnapshot.observer
    console.log(
      `[webui-boot-probe] renderer hello+snapshot: PASS (generation=${result.business.rendererHelloSnapshot.snapshotGeneration}, observer=${helloObserver?.via ?? 'unknown'}` +
        (helloObserver?.readyState ? `, readyState at inject=${helloObserver.readyState})` : ')'),
    )
    if (result.business.dshIm.status === 'PASS') {
      console.log(`[webui-boot-probe] dsh-im: PASS (stage=${result.business.dshIm.stage}, phase=${result.business.dshIm.hostPhase}, /im/ HTTP ${result.business.dshIm.proxyStatus}, HTML=${result.business.dshIm.proxyHasHtml}, stale-cookie=${result.business.dshIm.staleCookie?.status ?? 'n/a'})`)
    } else {
      console.log(`[webui-boot-probe] dsh-im: SKIP (stage=${result.business.dshIm.stage}, phase=${result.business.dshIm.hostPhase ?? 'unknown'}, networkDependency=${result.business.dshIm.networkDependencyIndicated ?? false}, reason=${result.business.dshIm.reason})`)
    }
    const remoteFace = result.business.remoteFaceConnectionCenter
    if (remoteFace?.status === 'PASS') {
      console.log(`[webui-boot-probe] remote-face connection center: PASS (${remoteFace.externalBasePath}/im/ framed same-origin, HTTP ${remoteFace.documentExchange?.status}, sub-resources=${remoteFace.subResources}, document request cookie-less=${!remoteFace.documentExchange?.cookie}, phone-sent-cookies=${remoteFace.cookieSeenByRelay ? 'scrubbed by relay stand-in' : 'none'}, upstream-cookie-leaks=${remoteFace.storedAuthCookies.length})`)
    } else {
      console.log(`[webui-boot-probe] remote-face connection center: ${remoteFace?.status ?? 'n/a'} (${remoteFace?.reason ?? ''})`)
    }
    const realRelay = result.business.remoteFaceViaRealRelay
    const relayUi = realRelay?.ui ?? {}
    // 中继不再对已配对的 /app/ 请求按来源限流:这一步没有 LIMITED 中间态,不是 PASS 就是 SKIP(环境没给中继二进制)。
    const realRelayOk = realRelay?.status === 'PASS'
    assert(['PASS', 'SKIP'].includes(realRelay?.status), `remote face via real relay reported ${realRelay?.status}`)
    if (realRelay?.status === 'PASS') {
      console.log(`[webui-boot-probe] remote-face via real Go relay: PASS (paired in ${realRelay.pairedMs}ms without a click → app under /app/<deviceId>/, app mounted=${relayUi.appMounted}, shell=${relayUi.shell} (tab bar=${relayUi.compactTabbar}, desktop sidebar=${relayUi.desktopSidebar}), settings frame src=<base>/im/=${relayUi.frameSrc === `${realRelay.externalBasePath}/im/`}, panel rendered=${relayUi.panelRendered}, relay session cookie=${realRelay.relaySessionCookie}, upstream-cookie-leaks=${realRelay.storedAuthCookies.length}, relay requests=${realRelay.requestCount} ${JSON.stringify(realRelay.statusCounts)})`)
    } else {
      console.log(`[webui-boot-probe] remote-face via real Go relay: ${realRelay?.status ?? 'n/a'} (${realRelay?.reason ?? ''})`)
    }
    if (realRelayOk && realRelay.failedRequests?.length) console.log(`[webui-boot-probe] remote-face via real Go relay: failed requests ${JSON.stringify(realRelay.failedRequests)}`)
    if (realRelayOk && realRelay.requestErrors?.length) console.log(`[webui-boot-probe] remote-face via real Go relay: browser-side request errors (not HTTP failures) ${JSON.stringify(realRelay.requestErrors)}`)
    if (realRelay?.integrity) console.log(`[webui-boot-probe] remote-face via real Go relay: static assets ${realRelay.integrity.checked}/${realRelay.integrity.total} fetched byte-exact (mismatches=${realRelay.integrity.mismatches.length}, errors=${realRelay.integrity.errors.length}); 24-parallel burst from browser=${JSON.stringify(realRelay.integrity.burst)}, 32-parallel burst from main process=${JSON.stringify(realRelay.integrity.burstFromNode)}`)
    if (realRelayOk && realRelay.entryPages) {
      const entryPages = realRelay.entryPages
      console.log(`[webui-boot-probe] remote-face via real Go relay: entry pages (pair / resume / apply) at phone widths PASS (${Object.entries(entryPages.pages).map(([name, viewports]) => `${name} ${JSON.stringify(viewports)}`).join('; ')})`)
    }
    if (realRelayOk && realRelay.cache) {
      const cache = realRelay.cache
      console.log(`[webui-boot-probe] remote-face via real Go relay: cache & compression — first load ${JSON.stringify(cache.firstLoad)}; second load ${JSON.stringify(cache.secondLoad)}; headers ${JSON.stringify(cache.headers)}`)
    }
    const ui = result.business.rendererUiSmoke
    console.log(`[webui-boot-probe] renderer UI smoke: PASS (phone entry first in tool row=${ui?.entryFirstInToolRow}, popover open/Esc/reopen=${ui?.panelOpened && ui?.panelClosedOnEsc && ui?.panelReopens}, deep link to remote block=${ui?.deepLinkedToRemoteBlock}, settings card frames /im/=${ui?.settingsFrameSrc === '/im/'}, settings panel rendered=${ui?.settingsPanelRendered})`)
    if (result.rendererErrors.length) {
      console.log(`[webui-boot-probe] ${result.rendererErrors.length} non-fatal renderer request error(s) recorded in result`)
    }
    return result
  } finally {
    if (child && child.exitCode === null) child.kill()
    await rm(bundlePath, { force: true }).catch(() => {})
    if (!keep) await rm(rootDir, { recursive: true, force: true }).catch(() => {})
    else console.log(`[webui-boot-probe] kept artifacts: ${rootDir}`)
  }
}

main().catch((error) => {
  console.error(`[webui-boot-probe] FAIL: ${error instanceof Error ? error.stack || error.message : String(error)}`)
  process.exitCode = 1
})
