const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash, generateKeyPairSync } = require('node:crypto')
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const { app, BrowserWindow, session } = require('electron')
const { WebSocket, WebSocketServer } = require('ws')

const MARKER = 'EA_REMOTE_ACCESS_PROBE'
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

async function startGateway() {
  const port = await freePort()
  const token = 'probe-bridge-token-'.concat(createHash('sha256').update(String(port)).digest('hex'))
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>remote probe</title></head><body><div id="root">remote-probe</div><script src="./assets/remote-probe.js"></script></body></html>'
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
  return { port: actualPort, token, close: async () => {
    for (const client of wss.clients) client.close()
    await new Promise((resolve) => wss.close(resolve))
    await new Promise((resolve) => server.close(resolve))
  } }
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
  const windows = []
  let agent
  let gateway
  let agentErr = ''
  const printAgentErr = () => { if (agentErr) console.error(`${MARKER}: agent stderr: ${agentErr.slice(-2000)}`) }
  try {
    await waitHttp(`${relayUrl}/health`)
    gateway = await startGateway()
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
    agent = spawn(agentBin, ['agent'], { cwd: rootDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    agent.stderr.on('data', (chunk) => { agentErr += chunk })
    const pairingWaiters = []
    let enabledResolve
    const enabled = new Promise((resolve) => { enabledResolve = resolve })
    lineReader(agent, (line) => {
      try {
        const event = JSON.parse(line)
        if (event.type === 'status' && event.status?.enabled === true) enabledResolve()
        if (event.type === 'pairing' && event.pairing) {
          const waiter = pairingWaiters.shift()
          if (waiter) waiter(event.pairing)
        }
      } catch {}
    })
    agent.stdin.write(`${JSON.stringify({
      relayUrl,
      gatewayUrl: `http://127.0.0.1:${gateway.port}`,
      bridgeToken: gateway.token,
      devicePrivateKey: privateKey,
      deviceName: 'probe-host',
      allowRelay: true,
    })}\n`)
    await withTimeout(enabled, 'agent registration')

    async function requestPair() {
      const pending = new Promise((resolve) => pairingWaiters.push(resolve))
      agent.stdin.write(`${JSON.stringify({ type: 'pair.create', requestId: `pair-${Date.now()}` })}\n`)
      return withTimeout(pending, 'pairing payload')
    }
    async function openController(payload, index, forceRelay = false) {
      const partition = `ea-remote-probe-${process.pid}-${index}`
      const browserSession = session.fromPartition(partition)
      const win = new BrowserWindow({
        width: 430,
        height: 860,
        show: false,
        webPreferences: {
          preload: undefined,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          session: browserSession,
        },
      })
      windows.push(win)
      const errors = []
      win.webContents.on('console-message', (event) => {
        if (event.level === 3) errors.push(String(event.message || ''))
      })
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
      await win.loadURL(`${relayUrl}/pair#${encoded}`)
      await withTimeout((async () => {
        for (;;) {
          const ready = await win.webContents.executeJavaScript(`document.getElementById('code')?.value?.length > 0`).catch(() => false)
          if (ready) return
          await sleep(50)
        }
      })(), `pair page ${index}`)
      if (forceRelay) {
        await win.webContents.executeJavaScript(`sessionStorage.setItem('ea-remote-force-relay', '1')`)
      }
      await win.webContents.executeJavaScript(`document.getElementById('claim').click()`)
      await withTimeout((async () => {
        for (;;) {
          if (win.isDestroyed()) throw new Error(`window ${index} destroyed`)
          const href = win.webContents.getURL()
          if (href.startsWith(`${relayUrl}/app/`)) return
          await sleep(50)
        }
      })(), `claim redirect ${index}`)
      const result = await withTimeout((async () => {
        for (;;) {
          const value = await win.webContents.executeJavaScript(`window.__eaRemoteProbe || null`).catch(() => null)
          if (value) return value
          await sleep(50)
        }
      })(), `remote RPC ${index}`)
      return { win, result, errors, partition }
    }

    const firstPayload = await requestPair()
    const first = await openController(firstPayload, 1)
    assert.equal(first.result.status, 'PASS', `first controller: ${JSON.stringify(first.result)}; errors=${first.errors.join(' | ')}`)
    assert.equal(first.result.mode, 'p2p', `first controller mode: ${first.result.mode}`)
    assert.deepEqual(first.result.reply, { echo: 'hello-remote' })

    const secondPayload = await requestPair()
    const second = await openController(secondPayload, 2)
    assert.equal(second.result.status, 'PASS', `second controller: ${JSON.stringify(second.result)}`)
    await withTimeout((async () => {
      for (;;) {
        const state = await first.win.webContents.executeJavaScript(`({ terminal: sessionStorage.getItem('ea-remote-terminal-session'), closed: window.__eaRemoteClosed, readyState: window.__eaRemoteTransport?.readyState, mode: window.__eaRemoteTransport?.mode })`).catch(() => null)
        if (state?.terminal || state?.closed) return
        await sleep(50)
      }
    })(), 'first controller terminal after replacement', 5000)

    const thirdPayload = await requestPair()
    const third = await openController(thirdPayload, 3, true)
    assert.equal(third.result.status, 'PASS', `relay controller: ${JSON.stringify(third.result)}; errors=${third.errors.join(' | ')}`)
    assert.equal(third.result.mode, 'relay', `relay controller mode: ${third.result.mode}`)
    assert.deepEqual(third.result.reply, { echo: 'hello-remote' })

    const result = {
      status: 'PASS',
      p2p: first.result,
      replaced: second.result,
      relay: third.result,
      firstTerminal: true,
    }
    console.log(`${MARKER}_RESULT ${JSON.stringify(result)}`)
    await writeFile(path.join(rootDir, 'result.json'), JSON.stringify(result, null, 2))
  } finally {
    if (!keepAlive.isDestroyed()) keepAlive.destroy()
    for (const win of windows) if (!win.isDestroyed()) win.destroy()
    if (agent && agent.exitCode === null) agent.kill()
    if (relay.exitCode === null) relay.kill()
    await gateway?.close().catch(() => {})
    await sleep(100)
    if (relayErr) console.error(`${MARKER}: relay stderr: ${relayErr.slice(-1000)}`)
    printAgentErr()
  }
}

app.whenReady().then(async () => {
  try {
    await main()
    app.exit(0)
  } catch (error) {
    console.error(`${MARKER}_FAIL ${error?.stack || error}`)
    app.exit(1)
  }
})
