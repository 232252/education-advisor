const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash, generateKeyPairSync, randomBytes } = require('node:crypto')
const { mkdir, readFile, writeFile } = require('node:fs/promises')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const { app, BrowserWindow, session } = require('electron')
const { WebSocketServer } = require('ws')

const MARKER = 'EA_REMOTE_ACCESS_PROBE'
// 窗口全部关掉时不要自动退出:收尾阶段 destroy() 掉最后一个窗口后,Electron 默认会立刻以 0 退出,
// 把真正的失败(FAIL 行 + 退出码 1)整个吞掉——探针必须自己决定什么时候退、以什么码退。
app.on('window-all-closed', () => {})
console.error(`${MARKER}: entry loaded pid=${process.pid} electron=${process.versions.electron || 'none'}`)
const rootDir = process.env.EA_PROBE_ROOT
const browserRoot = process.env.EA_PROBE_BROWSER_ROOT
const agentBin = process.env.EA_REMOTE_AGENT_BIN
if (!rootDir || !browserRoot || !agentBin) throw new Error(`${MARKER}: missing paths`)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function withTimeout(promise, label, ms = 30_000) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${MARKER}: timeout: ${label}`)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}
async function waitHttp(url) {
  await withTimeout((async () => {
    for (;;) {
      try {
        const response = await fetch(url)
        if (response.ok) return
      } catch {}
      await sleep(100)
    }
  })(), `HTTP ${url}`)
}
function lineReader(child, onLine) {
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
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

/** 起一个 Agent:写入启动配置,把 stdout 事件按类型分发给等待者。 */
function startAgent(config) {
  const child = spawn(agentBin, ['agent'], { cwd: rootDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const state = { child, stderr: '', waiters: new Map() }
  child.stderr.on('data', (chunk) => { state.stderr += chunk })
  lineReader(child, (line) => {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    const queue = state.waiters.get(event.type)
    if (!queue?.length) return
    const index = queue.findIndex((waiter) => waiter.predicate(event))
    if (index < 0) return
    const [waiter] = queue.splice(index, 1)
    waiter.resolve(event)
  })
  child.stdin.write(`${JSON.stringify(config)}\n`)
  return state
}
/** 先登记等待者再返回 promise:调用方随后才发指令,不会错过事件。 */
function waitForEvent(state, type, predicate, label, ms = 15_000) {
  const pending = new Promise((resolve) => {
    const queue = state.waiters.get(type) ?? []
    queue.push({ predicate, resolve })
    state.waiters.set(type, queue)
  })
  return withTimeout(pending, label, ms)
}

async function startGateway() {
  const port = await freePort()
  const token = 'probe-bridge-token-'.concat(createHash('sha256').update(String(port)).digest('hex'))
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>remote probe</title></head><body><div id="root">remote-probe</div><script src="./assets/remote-probe.js"></script></body></html>'
  // 实验申请页提交到设备的正文(经中继 → 设备隧道 → 这里的固定路径)
  const submissions = []
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end('bridge auth required')
      return
    }
    if (req.headers.host !== `127.0.0.1:${server.address().port}`) {
      res.writeHead(403).end('loopback host required')
      return
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(html)
      return
    }
    if (url.pathname === '/assets/remote-probe.js') {
      try {
        const body = await readFile(path.join(browserRoot, 'remote-probe.js'))
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(body)
      } catch {
        res.writeHead(404).end('missing probe bundle')
      }
      return
    }
    if (url.pathname === '/upload' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, bytes: Buffer.byteLength(body) }))
      return
    }
    // 与真实网关同形:申请页在设备侧只有这两个固定路径
    if (url.pathname === '/lab-apply/catalog' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({
        experiments: [
          { id: 'exp-1', name: '探究凸透镜成像', tag: '八年级物理' },
          { id: 'exp-2', name: '二氧化碳制取', tag: '初中' },
        ],
      }))
      return
    }
    if (url.pathname === '/lab-apply/submit' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      submissions.push({ body, contentType: req.headers['content-type'] ?? '' })
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, id: 'apply-probe-1' }))
      return
    }
    res.writeHead(404).end('not found')
  })
  const wss = new WebSocketServer({ server, path: '/ws' })
  wss.on('connection', (ws, req) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      ws.close(1008, 'bridge auth required')
      return
    }
    ws.send(JSON.stringify({ type: 'hello', capabilities: ['public-read', 'business-write'], generation: 1 }))
    ws.on('message', (raw) => {
      try {
        const frame = JSON.parse(String(raw))
        if (frame.type !== 'invoke' || frame.channel !== 'probe:echo') return
        ws.send(JSON.stringify({ id: frame.id, type: 'result', data: { echo: frame.args?.[0] } }))
      } catch {}
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const actualPort = server.address().port
  return { port: actualPort, token, submissions, close: async () => {
    for (const client of wss.clients) client.close()
    await new Promise((resolve) => wss.close(resolve))
    await new Promise((resolve) => server.close(resolve))
  } }
}

function hiddenWindow(partition, extra = {}) {
  return new BrowserWindow({
    width: 430,
    height: 860,
    show: false,
    webPreferences: {
      preload: undefined,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      session: session.fromPartition(partition),
    },
    ...extra,
  })
}

async function main() {
  const keepAlive = new BrowserWindow({ show: false, width: 320, height: 240, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } })
  const dataDir = path.join(rootDir, 'relay-data')
  await mkdir(dataDir, { recursive: true })
  const relayPort = await freePort()
  const relayUrl = `http://127.0.0.1:${relayPort}`
  const relay = spawn(agentBin, ['serve', '-addr', `127.0.0.1:${relayPort}`, '-public-url', relayUrl, '-data-dir', dataDir, '-dev-http'], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let relayErr = ''
  relay.stderr.on('data', (chunk) => { relayErr += chunk })
  // 第二个中继开启账号登录:配对走不登录的那个,登录与实验申请走这个
  const authPort = await freePort()
  const authRelayUrl = `http://127.0.0.1:${authPort}`
  const passwordFile = path.join(rootDir, 'relay-password.txt')
  const authDataDir = path.join(rootDir, 'relay-auth-data')
  await mkdir(authDataDir, { recursive: true })
  await writeFile(passwordFile, 'probe-password-123\n')
  const authRelay = spawn(agentBin, ['serve', '-addr', `127.0.0.1:${authPort}`, '-public-url', authRelayUrl, '-data-dir', authDataDir, '-dev-http', '-auth-user', 'probe-admin', '-auth-password-file', passwordFile], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let authRelayErr = ''
  authRelay.stderr.on('data', (chunk) => { authRelayErr += chunk })
  const windows = []
  const agents = []
  let gateway
  const printAgentErr = () => {
    for (const [index, agent] of agents.entries()) {
      if (agent.stderr) console.error(`${MARKER}: agent[${index}] stderr: ${agent.stderr.slice(-2000)}`)
    }
  }
  try {
    console.error(`${MARKER}: step relays spawned`)
    await waitHttp(`${relayUrl}/health`)
    await waitHttp(`${authRelayUrl}/health`)
    console.error(`${MARKER}: step both relays answering`)
    gateway = await startGateway()
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
    const hostConfig = { gatewayUrl: `http://127.0.0.1:${gateway.port}`, bridgeToken: gateway.token, devicePrivateKey: privateKey, deviceName: 'probe-host', allowRelay: true }
    const registered = (event) => event.status?.enabled === true
    const host = startAgent({ relayUrl, ...hostConfig })
    agents.push(host)
    await waitForEvent(host, 'status', registered, 'agent registration')

    async function requestPair() {
      const pending = waitForEvent(host, 'pairing', (event) => Boolean(event.pairing), 'pairing payload')
      host.child.stdin.write(`${JSON.stringify({ type: 'pair.create', requestId: `pair-${Date.now()}` })}\n`)
      return (await withTimeout(pending, 'pairing payload')).pairing
    }
    /** 打开配对链接:配对页读到 fragment 里的载荷就自动配对,全程不点任何按钮。 */
    async function openController(payload, index, { forceRelay = false, hold = false } = {}) {
      const partition = `ea-remote-probe-${process.pid}-${index}`
      const win = hiddenWindow(partition)
      windows.push(win)
      const errors = []
      win.webContents.on('console-message', (event) => {
        if (event.level === 3) errors.push(String(event.message || ''))
      })
      if (forceRelay) {
        // 「这台手机没有 WebRTC」:探针脚本按 User Agent 识别
        win.webContents.setUserAgent(`${win.webContents.getUserAgent()} ea-probe-force-relay`)
      }
      if (hold) {
        // 「保持连接」:测完后不断开,留给后面观察关闭原因的场景。先在同一源落一页,
        // 把标记写进 sessionStorage(整页跳转不丢)。
        await win.loadURL(`${relayUrl}/resume`)
        await win.webContents.executeJavaScript(`sessionStorage.setItem('ea-probe-hold', '1')`)
      }
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
      const startedAt = Date.now()
      await win.loadURL(`${relayUrl}/pair#${encoded}`)
      await withTimeout((async () => {
        for (;;) {
          if (win.isDestroyed()) throw new Error(`window ${index} destroyed`)
          const href = win.webContents.getURL()
          if (href.startsWith(`${relayUrl}/app/`)) return
          await sleep(20)
        }
      })(), `pair redirect ${index}`)
      const pairedMs = Date.now() - startedAt
      const result = await withTimeout((async () => {
        for (;;) {
          const value = await win.webContents.executeJavaScript(`window.__eaRemoteProbe || null`).catch(() => null)
          if (value) return value
          await sleep(50)
        }
      })(), `remote RPC ${index}`)
      return { win, result, errors, partition, pairedMs }
    }

    // 1) 扫码直连:不用点「安全连接」;先经中继立即可用,P2P 打通后无感切换
    console.error(`${MARKER}: step host registered`)
    const firstPayload = await requestPair()
    assert.equal(typeof firstPayload.deviceId, 'string')
    console.error(`${MARKER}: step pairing payload issued`)
    const first = await openController(firstPayload, 1)
    console.error(`${MARKER}: step first controller ${JSON.stringify(first.result)}`)
    assert.equal(first.result.status, 'PASS', `first controller: ${JSON.stringify(first.result)}; errors=${first.errors.join(' | ')}`)
    assert.equal(first.result.openMode, 'relay', `first controller must be usable over the relay right away: ${JSON.stringify(first.result)}`)
    assert.equal(first.result.upgradedTo, 'p2p', `first controller must switch to P2P: ${JSON.stringify(first.result)}`)
    assert.deepEqual(first.result.reply, { echo: 'after-upgrade' })
    // 以前要先等 P2P 失败 9 秒才用中继;现在配对完成即可用,不应再接近那个量级
    assert.ok(first.pairedMs < 8000, `pairing took ${first.pairedMs}ms`)

    // 2) 新扫码挤掉旧控制者
    const secondPayload = await requestPair()
    const second = await openController(secondPayload, 2)
    assert.equal(second.result.status, 'PASS', `second controller: ${JSON.stringify(second.result)}`)
    assert.equal(second.result.upgradedTo, 'p2p', `second controller must switch to P2P: ${JSON.stringify(second.result)}`)
    await withTimeout((async () => {
      for (;;) {
        const state = await first.win.webContents.executeJavaScript(`({ terminal: sessionStorage.getItem('ea-remote-terminal-session'), closed: window.__eaRemoteClosed, readyState: window.__eaRemoteTransport?.readyState, mode: window.__eaRemoteTransport?.mode })`).catch(() => null)
        if (state?.terminal || state?.closed) return
        await sleep(50)
      }
    })(), 'first controller terminal after replacement', 5000)

    // 3) 没有 WebRTC 的环境:留在中继上,照常可用
    console.error(`${MARKER}: step second controller ${JSON.stringify(second.result)}`)
    const thirdPayload = await requestPair()
    const third = await openController(thirdPayload, 3, { forceRelay: true })
    assert.equal(third.result.status, 'PASS', `relay controller: ${JSON.stringify(third.result)}; errors=${third.errors.join(' | ')}`)
    assert.equal(third.result.mode, 'relay', `relay controller mode: ${third.result.mode}`)
    assert.equal(third.result.upgradedTo, null)
    assert.deepEqual(third.result.reply, { echo: 'hello-remote' })

    console.error(`${MARKER}: step relay-only controller ${JSON.stringify(third.result)}`)
    // 4) 必须登录才能用:中继开了账号登录后,没登录的设备注册不了
    const health = await (await fetch(`${authRelayUrl}/health`)).json()
    assert.equal(health.status, 'ok')
    assert.equal(health.auth, 'required', `health must announce login: ${JSON.stringify(health)}`)
    const denied = startAgent({ relayUrl: authRelayUrl, ...hostConfig })
    agents.push(denied)
    const denial = await waitForEvent(denied, 'auth', () => true, 'auth event for a device that did not log in')
    assert.match(String(denial.message), /login/i)
    denied.child.kill()

    console.error(`${MARKER}: step denied agent reported ${JSON.stringify(denial)}`)
    const login = async (password) => {
      const response = await fetch(`${authRelayUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'probe-admin', password }),
      })
      return { status: response.status, body: await response.json().catch(() => null) }
    }
    const wrong = await login('wrong-password')
    assert.equal(wrong.status, 401, `wrong password must be rejected: ${wrong.status}`)
    assert.equal(wrong.body?.token, undefined)
    const right = await login('probe-password-123')
    assert.equal(right.status, 200, `correct password must be accepted: ${right.status}`)
    assert.match(String(right.body?.token), /^[A-Za-z0-9_-]{43}$/)

    const authed = startAgent({ relayUrl: authRelayUrl, ...hostConfig, accountToken: right.body.token })
    agents.push(authed)
    const registration = await waitForEvent(authed, 'status', registered, 'agent registration with an account token')
    const deviceId = registration.status.deviceId

    console.error(`${MARKER}: step login ok, agent registered with token`)
    // 5) 实验申请一次性链接:签发 → 申请人填写提交 → 同一链接不能再交第二次
    const applyPending = waitForEvent(authed, 'apply', (event) => Boolean(event.apply), 'apply link payload')
    authed.child.stdin.write(`${JSON.stringify({ type: 'apply.create', requestId: 'apply-1' })}\n`)
    const applyEvent = await applyPending
    const applyPayload = applyEvent.apply
    assert.equal(applyEvent.requestId, 'apply-1')
    assert.equal(applyPayload.v, 1)
    assert.equal(applyPayload.relay, authRelayUrl)
    assert.equal(applyPayload.deviceId, deviceId)
    assert.match(String(applyPayload.code), /^[A-Za-z0-9_-]{22}$/)
    const nowSeconds = Math.floor(Date.now() / 1000)
    assert.ok(applyPayload.exp > nowSeconds + 500 && applyPayload.exp <= nowSeconds + 600, `apply link must live 10 minutes: ${applyPayload.exp - nowSeconds}s`)

    const post = (pathname, body) => fetch(`${authRelayUrl}${pathname}`, {
      method: 'POST',
      headers: { Origin: authRelayUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    // 伪造的申请码 / 换个设备:一律到不了设备
    assert.equal((await post('/apply/catalog', { deviceId, code: 'forged-code' })).status, 400)
    assert.equal((await post('/apply/catalog', { deviceId: 'another-device', code: applyPayload.code })).status, 400)

    const applyUrl = `${authRelayUrl}/apply#${Buffer.from(JSON.stringify(applyPayload), 'utf8').toString('base64url')}`
    console.error(`${MARKER}: step apply link issued, forged code rejected`)
    const applyWin = hiddenWindow(`ea-remote-probe-${process.pid}-apply`)
    windows.push(applyWin)
    await applyWin.loadURL(applyUrl)
    const statusText = (win) => win.webContents.executeJavaScript(`document.getElementById('status').textContent`).catch(() => '')
    await withTimeout((async () => {
      for (;;) {
        const ready = await applyWin.webContents.executeJavaScript(`!document.getElementById('form').hidden && document.querySelectorAll('#experiments input').length`).catch(() => false)
        if (ready === 2) return
        if ((await statusText(applyWin)).length) throw new Error(`apply page stopped early: ${await statusText(applyWin)}`)
        await sleep(50)
      }
    })(), 'apply catalog')
    // 申请码读完就从地址栏抹掉,不随截图 / 历史记录外泄
    assert.equal(await applyWin.webContents.executeJavaScript('location.hash'), '')
    await applyWin.webContents.executeJavaScript(`(() => {
      document.getElementById('applicant').value = '测试甲'
      document.getElementById('contact').value = 'teacher-a@example.com'
      document.getElementById('when').value = '周四下午'
      document.querySelectorAll('#experiments input')[0].click()
      document.getElementById('extra').value = '自制电磁铁'
      document.getElementById('notes').value = '需要两间实验室'
      document.getElementById('form').requestSubmit()
      return true
    })()`)
    const submittedStatus = await withTimeout((async () => {
      for (;;) {
        // 提交期间页面先显示「正在提交…」,等它换成最终结果
        const text = await statusText(applyWin)
        if (text && !text.includes('正在提交')) return text
        await sleep(50)
      }
    })(), 'apply submit status')
    assert.match(submittedStatus, /已提交/, `applicant must see a confirmation: ${submittedStatus}`)

    // 正文经中继 → 设备隧道 → 设备上的固定路径;中继带来的头不透传
    assert.equal(gateway.submissions.length, 1)
    assert.match(gateway.submissions[0].contentType, /^application\/json/)
    const submitted = JSON.parse(gateway.submissions[0].body)
    assert.deepEqual(submitted, {
      applicantName: '测试甲',
      contact: 'teacher-a@example.com',
      useTime: '周四下午',
      className: '',
      experimentIds: ['exp-1'],
      extraExperiments: ['自制电磁铁'],
      notes: '需要两间实验室',
    })

    // 一次成功提交即作废:再交一次是 410,到不了设备
    const again = await post('/apply/submit', { deviceId, code: applyPayload.code, application: { applicantName: '测试乙' } })
    assert.equal(again.status, 410, `a used link must be gone: ${again.status}`)
    assert.equal(gateway.submissions.length, 1)
    const reuseWin = hiddenWindow(`ea-remote-probe-${process.pid}-apply-reuse`)
    windows.push(reuseWin)
    await reuseWin.loadURL(applyUrl)
    const reuseStatus = await withTimeout((async () => {
      for (;;) {
        const text = await statusText(reuseWin)
        if (text) return text
        await sleep(50)
      }
    })(), 'used apply link status')
    assert.match(reuseStatus, /已使用或已过期/, `applicant must be told the link is gone: ${reuseStatus}`)

    /** 「保持连接」的窗口:等它的连接被关掉,回报中继给的原因(没给是 null)。 */
    async function transportClose(win, label) {
      return withTimeout((async () => {
        for (;;) {
          if (win.isDestroyed()) throw new Error(`window destroyed (${label})`)
          const state = await win.webContents.executeJavaScript(`window.__eaRemoteTransportClosed ? (window.__eaRemoteCloseReason ?? 'none') : null`).catch(() => null)
          if (state) return state === 'none' ? null : state
          await sleep(20)
        }
      })(), label)
    }
    /** 等窗口里的探针重新跑出结果(整页跳转后 window 对象是新的,旧结果不会串过来)。 */
    async function probePass(win, label) {
      return withTimeout((async () => {
        for (;;) {
          if (win.isDestroyed()) throw new Error(`window destroyed (${label})`)
          const value = await win.webContents.executeJavaScript(`window.__eaRemoteProbe || null`).catch(() => null)
          if (value?.status === 'FAIL') throw new Error(`${label}: ${JSON.stringify(value)}`)
          if (value?.status === 'PASS' && await win.webContents.executeJavaScript(`Boolean(window.__eaRemoteTransport)`).catch(() => false)) return value
          await sleep(50)
        }
      })(), label)
    }

    // 6) 访问钥匙:扫一次,以后凭中继发的「记住这台手机」凭据随时能连
    console.error(`${MARKER}: step apply link consumed`)
    const hostDeviceId = firstPayload.deviceId
    const keyMaterial = {
      code: randomBytes(32).toString('base64url'),
      hostPrivateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
    }
    const keyPending = waitForEvent(host, 'key', (event) => event.requestId === 'key-1', 'access key payload')
    host.child.stdin.write(`${JSON.stringify({ type: 'key.set', requestId: 'key-1', accessKey: keyMaterial })}\n`)
    const keyPayload = (await keyPending).key
    assert.equal(keyPayload.kind, 'key')
    assert.equal(keyPayload.exp, undefined, 'an access key has no expiry')
    assert.equal(keyPayload.deviceId, hostDeviceId)
    assert.match(String(keyPayload.code), /^[A-Za-z0-9_-]{43}$/)
    assert.equal((await (await fetch(`${relayUrl}/health`)).json()).accessKey, true, 'health must announce access keys')

    console.error(`${MARKER}: step access key issued`)
    // 这台「手机」没有 WebRTC(留在中继上,关闭原因来得干脆),并且测完后保持连接
    const phone = await openController(keyPayload, 4, { forceRelay: true, hold: true })
    assert.equal(phone.result.status, 'PASS', `key controller: ${JSON.stringify(phone.result)}; errors=${phone.errors.join(' | ')}`)
    // 中继发的「记住这台手机」凭据:HttpOnly,页面脚本读不到
    const remember = await session.fromPartition(phone.partition).cookies.get({ name: 'ea-remote-remember' })
    assert.equal(remember.length, 1, 'the relay must remember a phone that paired with an access key')
    assert.equal(remember[0].httpOnly, true)
    // 恢复不抢座:这台手机自己的控制通道还连着,再发恢复请求是 409
    const resumeRequest = async () => {
      const viewer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      const response = await fetch(`${relayUrl}/app/${encodeURIComponent(hostDeviceId)}/resume`, {
        method: 'POST',
        headers: { Origin: relayUrl, 'Content-Type': 'application/json', Cookie: `ea-remote-remember=${remember[0].value}` },
        body: JSON.stringify({ eph: viewer.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') }),
      })
      await response.arrayBuffer()
      return response.status
    }
    assert.equal(await resumeRequest(), 409, 'resume must not preempt a live controller')

    console.error(`${MARKER}: step key controller connected, remembered, resume busy`)
    // 电脑端重启应用:中继告诉手机「电脑不在线」;恢复页自己等它回来,不用重新扫码
    const offline = transportClose(phone.win, 'phone told the computer is offline')
    host.child.kill()
    assert.equal(await offline, 'device-offline')
    const resumeUrl = (reason) => `${relayUrl}/resume?deviceId=${encodeURIComponent(hostDeviceId)}&reason=${reason}`
    await phone.win.loadURL(resumeUrl('device-offline'))
    const waiting = await withTimeout((async () => {
      for (;;) {
        const text = await statusText(phone.win)
        if (text.includes('电脑不在线')) return text
        await sleep(50)
      }
    })(), 'resume page waiting for the computer')
    const restarted = startAgent({ relayUrl, ...hostConfig, accessKey: keyMaterial })
    agents.push(restarted)
    const viaKey = waitForEvent(restarted, 'status', (event) => event.status?.controllerViaKey === true, 'controller connected via key')
    await waitForEvent(restarted, 'status', registered, 'agent re-registration')
    const resumeStartedAt = Date.now()
    await probePass(phone.win, 'auto-resume after the agent restarts')
    const autoResumeMs = Date.now() - resumeStartedAt
    await viaKey

    console.error(`${MARKER}: step auto-resumed after agent restart ${autoResumeMs}ms (${waiting})`)
    // 电脑端一键断开:手机收到明确的原因;恢复页不自动抢回,等人点「重新连接」
    const ownerClose = transportClose(phone.win, 'phone told the owner disconnected it')
    restarted.child.stdin.write(`${JSON.stringify({ type: 'revoke' })}\n`)
    assert.equal(await ownerClose, 'owner')
    await phone.win.loadURL(resumeUrl('owner'))
    assert.equal(await statusText(phone.win), '电脑端断开了这次连接。')
    await sleep(1000)
    assert.ok(phone.win.webContents.getURL().includes('/resume?'), 'the resume page must not reconnect on its own after the owner disconnected')
    assert.equal(await phone.win.webContents.executeJavaScript(`document.getElementById('retry').hidden`), false)
    await phone.win.webContents.executeJavaScript(`document.getElementById('retry').click()`)
    await probePass(phone.win, 'manual reconnect after the owner disconnected')

    console.error(`${MARKER}: step owner disconnect shown, manual reconnect ok`)
    // 作废钥匙:凭它连着的手机被断开(明确原因),以后也恢复不了
    const keyClose = transportClose(phone.win, 'phone told the key was revoked')
    restarted.child.stdin.write(`${JSON.stringify({ type: 'key.revoke', requestId: 'key-revoke-1' })}\n`)
    assert.equal(await keyClose, 'key-revoked')
    assert.equal(await resumeRequest(), 401, 'a revoked key must not resume')
    // 手机直接打开应用(比如从书签):没有有效会话,回落到恢复页
    const navigation = await fetch(`${relayUrl}/app/${encodeURIComponent(hostDeviceId)}/`, { headers: { Accept: 'text/html', 'Sec-Fetch-Dest': 'document' }, redirect: 'manual' })
    assert.equal(navigation.status, 200)
    assert.match(await navigation.text(), /id="ea-resume"/)
    await phone.win.loadURL(resumeUrl('key-revoked'))
    assert.match(await statusText(phone.win), /访问钥匙已作废/)
    // 固定下来的设备公钥一并清掉:旧钥匙以后验不过也不用留
    assert.equal(await phone.win.webContents.executeJavaScript(`Object.keys(JSON.parse(localStorage.getItem('ea-remote-pins') || '{}')).length`), 0)
    console.error(`${MARKER}: step key revoked, phone cannot resume`)

    const accessKey = {
      remembered: true,
      resumeBusy: 409,
      offlineReason: 'device-offline',
      autoResumeMs,
      ownerReason: 'owner',
      manualReconnect: true,
      revokedReason: 'key-revoked',
      resumeAfterRevoke: 401,
    }
    const result = {
      status: 'PASS',
      p2p: first.result,
      replaced: second.result,
      relay: third.result,
      firstTerminal: true,
      pairedMs: { first: first.pairedMs, second: second.pairedMs, relayOnly: third.pairedMs },
      auth: { healthAuth: health.auth, deniedWithoutLogin: true, wrongPassword: wrong.status, registeredWithToken: true },
      apply: { ttlSeconds: applyPayload.exp - nowSeconds, submitted, secondSubmit: again.status },
      accessKey,
    }
    await writeFile(path.join(rootDir, 'result.json'), JSON.stringify(result, null, 2))
    // 同步写:app.exit 不等异步管道,最后一行必须是同步落下的
    process.stdout.write(`${MARKER}_RESULT ${JSON.stringify(result)}\n`)
  } finally {
    if (!keepAlive.isDestroyed()) keepAlive.destroy()
    for (const win of windows) if (!win.isDestroyed()) win.destroy()
    for (const agent of agents) if (agent.child.exitCode === null) agent.child.kill()
    if (relay.exitCode === null) relay.kill()
    if (authRelay.exitCode === null) authRelay.kill()
    await gateway?.close().catch(() => {})
    await sleep(100)
    if (relayErr) console.error(`${MARKER}: relay stderr: ${relayErr.slice(-1000)}`)
    if (authRelayErr) console.error(`${MARKER}: auth relay stderr: ${authRelayErr.slice(-1000)}`)
    printAgentErr()
  }
}

app.whenReady().then(async () => {
  try {
    await main()
    app.exit(0)
  } catch (error) {
    // 同步写:app.exit 不等异步管道,最后一行必须是同步落下的
    process.stderr.write(`${MARKER}_FAIL ${error?.stack || error}\n`)
    app.exit(1)
  }
})
