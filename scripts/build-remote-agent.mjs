import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_PACKAGE = './cmd/ea-remote'

function targetFor(platform = process.platform, arch = process.arch) {
  const goos = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[platform]
  const goarch = { x64: 'amd64', arm64: 'arm64', ia32: '386' }[arch]
  if (!goos || !goarch) throw new Error(`Unsupported remote Agent target: ${platform}/${arch}`)
  return { goos, goarch, binary: goos === 'windows' ? 'ea-remote.exe' : 'ea-remote' }
}

export function buildRemoteAgent(options = {}) {
  const root = options.root ?? ROOT
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const env = options.env ?? process.env
  const run = options.run ?? spawnSync
  const target = targetFor(platform, arch)
  const source = resolve(root, env.EA_REMOTE_AGENT_SOURCE ?? join(root, 'server'))
  const goPackage = env.EA_REMOTE_AGENT_PACKAGE ?? (env.EA_REMOTE_AGENT_SOURCE ? '.' : DEFAULT_PACKAGE)
  if (!existsSync(join(source, 'go.mod'))) {
    throw new Error(
      `Remote Agent Go source not found at ${source}. ` +
        'Set EA_REMOTE_AGENT_SOURCE to the directory containing the Agent go.mod.',
    )
  }

  const outputDir = join(root, 'resources', 'ea-remote')
  // A packaging host may have built another OS/arch previously. Never let that
  // stale binary ride along in extraResources.
  rmSync(outputDir, { recursive: true, force: true })
  mkdirSync(outputDir, { recursive: true })
  const output = join(outputDir, target.binary)
  const result = run(
    env.EA_REMOTE_AGENT_GO ?? 'go',
    ['build', '-trimpath', '-ldflags', '-s -w', '-o', output, goPackage],
    {
      cwd: source,
      shell: false,
      stdio: 'inherit',
      env: {
        ...env,
        CGO_ENABLED: '0',
        GOOS: target.goos,
        GOARCH: target.goarch,
      },
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Remote Agent build failed with exit code ${result.status ?? 'unknown'}`)
  }
  if (!existsSync(output)) throw new Error(`Remote Agent build did not produce ${output}`)
  if (platform !== 'win32') chmodSync(output, 0o755)
  const entries = readdirSync(outputDir)
  if (entries.length !== 1 || entries[0] !== target.binary) {
    throw new Error(`Remote Agent output directory must contain only ${target.binary}`)
  }
  const bytes = statSync(output).size
  console.log(
    `[build-remote-agent] ${platform}/${arch}: ${output} (${bytes} bytes, ${(bytes / 1024 / 1024).toFixed(2)} MiB)`,
  )
  return { output, bytes, platform, arch }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  try {
    buildRemoteAgent()
  } catch (error) {
    console.error(`[build-remote-agent] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
