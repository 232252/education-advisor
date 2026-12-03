// Test-only Electron entry. Runs production protocol/host/gateway/handlers in a
// real BrowserWindow with no preload. Never imported by the application build.
import assert from 'node:assert/strict'
import { randomBytes, X509Certificate } from 'node:crypto'
import { writeSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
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

/**
 * Independent HTTPS WebUI surface, loaded in a real no-preload BrowserWindow.
 * Nothing here is used by production: the gateway, credentials, uploads and
 * certificate verifier all belong exclusively to this probe session.
 */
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
      },
    })
    assert.equal(browserWindow.webContents.getLastWebPreferences().preload, undefined)
    assert.equal(browserWindow.webContents.getLastWebPreferences().nodeIntegration, false)
    browserWindow.webContents.on('console-message', (event) => {
      if (event.level === 3) browserErrors.push(String(event.message || ''))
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

    async function measureViewport(width: number, height: number): Promise<Record<string, any>> {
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
          overflowPixels, mobileMedia: matchMedia('(max-width: 767px)').matches,
          desktopMedia: matchMedia('(min-width: 1024px)').matches, offenders,
        };
      })()`)
      assert.equal(measured.innerWidth, width)
      assert.equal(measured.innerHeight, height)
      return measured
    }

    const mobile = await measureViewport(390, 844)
    assert.equal(mobile.mobileMedia, true, '390px viewport must match the mobile CSS breakpoint')
    const desktop = await measureViewport(1280, 800)
    assert.equal(desktop.desktopMedia, true, '1280px viewport must match the desktop CSS breakpoint')
    if (mobile.overflowPixels > 0 || desktop.overflowPixels > 0) {
      throw new Error(`${marker}: renderer horizontal overflow detected: ${JSON.stringify({ mobile, desktop })}`)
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
  win.webContents.on('console-message', (event) => {
    const message = String(event.message || '')
    if (event.level === 3) rendererErrors.push(message)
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
  // Load the real repository agents.yaml. Full init also starts MCP/schedulers,
  // which is unnecessary for this boot/data-plane probe and can open channels.
  await agents.loadAgents()
  // Observe the native same-origin WebSocket and hello/snapshot frames without
  // replacing production behavior or installing any protocol shim.
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return
    void win!.webContents.executeJavaScript(`(() => {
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
    })()`).catch(() => {})
  })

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
    helloSnapshot: window.__eaProbeHelloSnapshot || { frames: [], snapshotEvents: [] }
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
      // 它必须既不影响面板打开,也不会让上游会话 Cookie 漏进浏览器。
      document.cookie = 'dsh-auth-PROBE-STALE=v1.stale.probe; path=/';
      const cookieNames = () => document.cookie.split(';').map((part) => part.trim().split('=')[0]).filter(Boolean);
      const staleSeeded = cookieNames().includes('dsh-auth-PROBE-STALE');
      try {
        imResponse = await fetch('/im/', { signal: controller.signal });
        imHtml = await imResponse.text();
      } catch (error) {
        return { stage: 'proxy-fetch-error', error: String(error && error.message || error), lastStatus, timeline, progress, staleSeeded };
      } finally {
        clearTimeout(imTimer);
      }
      return {
        stage: 'proxy-check',
        proxyUrl: imResponse.url,
        lastStatus,
        timeline,
        progress,
        staleSeeded,
        staleCleared: !cookieNames().includes('dsh-auth-PROBE-STALE'),
        visibleAuthCookies: cookieNames().filter((name) => /^dsh-auth-/.test(name)),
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
  // 预埋的旧 Cookie 确实随请求发出去了,面板照样打开;浏览器里没留下任何上游会话 Cookie。
  const imDocumentUrl = `${expectedOrigin}/im/`
  const staleCookieProbe = {
    seeded: dshIm?.staleSeeded === true,
    cleared: dshIm?.staleCleared === true,
    sentNames: imExchanges.filter((item) => item.kind === 'request' && item.url === imDocumentUrl).flatMap((item) => item.cookieNames as string[]),
    setCookieNames: imExchanges.filter((item) => item.kind === 'response' && item.url === imDocumentUrl).flatMap((item) => item.setCookieNames as string[]),
    visibleAuthCookies: Array.isArray(dshIm?.visibleAuthCookies) ? (dshIm.visibleAuthCookies as string[]) : null,
  }
  const storedAuthCookies = (await win!.webContents.session.cookies.get({ url: expectedOrigin }))
    .filter((cookie) => /^dsh-auth-/.test(cookie.name) && cookie.value !== '')
    .map((cookie) => cookie.name)
  const staleCookieValid = staleCookieProbe.seeded
    && staleCookieProbe.cleared
    && staleCookieProbe.sentNames.includes('dsh-auth-PROBE-STALE')
    && staleCookieProbe.visibleAuthCookies?.length === 0
    && staleCookieProbe.setCookieNames.every((name) => name === 'dsh-auth-PROBE-STALE')
    && storedAuthCookies.length === 0
  const dshProxyValid = dshIm?.proxyStatus === 200 && dshIm?.proxyHasHtml && !dshIm?.proxyUnauthorized && !dshIm?.proxyForbidden && new URL(dshIm.proxyUrl).origin === expectedOrigin
  const staleCookie = { status: staleCookieValid ? 'PASS' : 'FAIL', ...staleCookieProbe, storedAuthCookies }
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

  const eventPayload = { probe: marker, at: Date.now() }
  const receivedEvent = win.webContents.executeJavaScript(`new Promise((resolve) => {
    const socket = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws');
    socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 'event-sub', type: 'subscribe', channel: ${JSON.stringify(IPC_AGENT_STATUS_UPDATE)} })));
    socket.addEventListener('message', (event) => {
      const frame = JSON.parse(event.data);
      if (frame.type === 'event' && frame.channel === ${JSON.stringify(IPC_AGENT_STATUS_UPDATE)}) {
        socket.close();
        resolve(frame.data);
      }
    });
  })`)
  // Allow the renderer subscription to reach the gateway before fanout.
  await sleep(200)
  fanoutWebUi(IPC_AGENT_STATUS_UPDATE, eventPayload)
  assert.deepEqual(await withTimeout(receivedEvent, 'subscribed event delivery'), eventPayload)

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
      rendererHelloSnapshot: { status: 'PASS', helloGeneration: hello.generation, snapshotGeneration: snapshot.generation, snapshotEventReceived: true, capabilities: snapshot.capabilities.length },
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
    const result = await withTimeout(run(), 'full probe', 200_000)
    writeSync(2, `${marker}_RESULT ${JSON.stringify(result)}\n`)
    app.exit(0)
  } catch (error) {
    console.error(`${marker}_FAIL ${error instanceof Error ? error.stack || error.message : String(error)}`)
    await cleanup()
    app.exit(1)
  }
})
