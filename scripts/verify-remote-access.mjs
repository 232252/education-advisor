#!/usr/bin/env node
// Real Electron + Go Relay/Agent probe: QR pairing without a click, relay-first with a
// seamless P2P switch, controller replacement, relay-only (no WebRTC) environments,
// account login on the relay, the one-shot lab application link, and the access key
// (scan once → resume after an agent restart, owner disconnect needs a tap, revoke is final).
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { build } from 'vite'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const keepArtifacts = process.env.EA_REMOTE_PROBE_KEEP === '1'
const rootDir = await mkdtemp(path.join(repoRoot, 'node_modules', '.ea-remote-probe-'))
const browserRoot = path.join(rootDir, 'browser')
const agentBin = process.env.EA_REMOTE_AGENT_BIN || path.join(rootDir, process.platform === 'win32' ? 'ea-remote.exe' : 'ea-remote')
let child

try {
  if (!process.env.EA_REMOTE_AGENT_BIN) {
    const built = spawnSync('go', ['-C', path.join(repoRoot, 'server'), 'build', '-trimpath', '-ldflags=-s -w', '-o', agentBin, './cmd/ea-remote'], { stdio: 'inherit' })
    if (built.status !== 0) throw new Error(`Go Agent build failed: ${built.status}`)
  }

  await build({
    configFile: false,
    root: repoRoot,
    logLevel: 'warn',
    build: {
      outDir: browserRoot,
      emptyOutDir: true,
      minify: false,
      target: 'chrome156',
      lib: {
        entry: path.join(repoRoot, 'tests/electron/remote-access-browser-entry.ts'),
        formats: ['iife'],
        name: 'EARemoteProbe',
        fileName: 'remote-probe',
      },
      rollupOptions: { output: { entryFileNames: 'remote-probe.js' } },
    },
    resolve: { alias: { '@shared': path.join(repoRoot, 'src/shared') } },
  })

  const env = {
    ...process.env,
    EA_PROBE_ROOT: rootDir,
    EA_PROBE_BROWSER_ROOT: browserRoot,
    EA_REMOTE_AGENT_BIN: agentBin,
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  delete env.VITE_DEV_SERVER_URL
  child = spawn(electron, [path.join(repoRoot, 'tests/electron/remote-access-probe.main.cjs')], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += String(chunk); process.stdout.write(chunk) })
  child.stderr.on('data', (chunk) => { output += String(chunk); process.stderr.write(chunk) })
  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => child?.kill(), 180_000)
    child.once('error', reject)
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }) })
  })
  // 结果以 stdout 里的标记行为准;Windows 上 app.exit 偶尔会截掉最后一行,这时读探针落盘的 result.json
  const match = /EA_REMOTE_ACCESS_PROBE_RESULT (\{.*\})/.exec(output)
  const result = match
    ? JSON.parse(match[1])
    : await readFile(path.join(rootDir, 'result.json'), 'utf8').then(
        (raw) => JSON.parse(raw),
        () => null,
      )
  if (!result) throw new Error(`Probe exited without result: ${JSON.stringify(exit)}`)
  if (exit.code !== 0 || result.status !== 'PASS') throw new Error(`Probe failed: ${JSON.stringify(result)}`)
  console.log(
    '[remote-access-probe] PASS: QR pairing (no click), relay-first + P2P switch, replacement, relay-only, relay account login, one-shot lab application link, access key (scan once → resume after an agent restart, owner disconnect needs a tap, revoke is final)',
  )
  console.log(
    `[remote-access-probe] paired in ${JSON.stringify(result.pairedMs)}; P2P switch in ${result.p2p?.upgradeMs}ms; apply link TTL ${result.apply?.ttlSeconds}s`,
  )
  console.log(
    `[remote-access-probe] access key: remembered=${result.accessKey?.remembered} resume-while-connected=${result.accessKey?.resumeBusy} auto-resume=${result.accessKey?.autoResumeMs}ms owner=${result.accessKey?.ownerReason} revoke=${result.accessKey?.revokedReason} resume-after-revoke=${result.accessKey?.resumeAfterRevoke}`,
  )
} finally {
  if (child && child.exitCode === null) child.kill()
  if (keepArtifacts) console.log(`[remote-access-probe] kept artifacts: ${rootDir}`)
  else await rm(rootDir, { recursive: true, force: true }).catch(() => {})
}
