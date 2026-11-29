// =============================================================
// dsh 0.2.2 带的 node-addon-require-builtin 只认 43.0.0 / 44.0.0 / 44.7.0 /
// 45.0.0-alpha.6（rc.1 与 rc.5 相同，electron-fingerprint 用例对着真实安装包守着）。
// 本应用是 Electron 45，用它自己的 exe 加 ELECTRON_RUN_AS_NODE 去跑 dsh，
// requireBuiltin 直接拒绝。机器上的独立 node（打包态是 resources/dsh-node）
// 可以。闭包本身放在 runtime zip 里，首启解到 userData，不进 app.asar。
// =============================================================

import { execFileSync, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'

let cachedNode: string | null = null
let hooked = false
let configuredNode: string | undefined

type SpawnLike = (
  command: string,
  args?: readonly string[] | SpawnOptions,
  options?: SpawnOptions,
) => unknown

/** Array.isArray 的类型谓词是 any[]，消不掉 readonly string[]，假分支会把参数表留在选项上。 */
function isArgList(
  value: readonly string[] | SpawnOptions | undefined,
): value is readonly string[] {
  return Array.isArray(value)
}

function isDshLaunchArg(arg: string): boolean {
  const normalized = arg.replaceAll('\\', '/')
  return normalized.includes('/@deepseek-ai/dsh/') || normalized.endsWith('/dsh/lib/bin.js')
}

export function rewriteDshCommand(
  command: string,
  args: readonly string[] | undefined | object,
  electronPath: string,
  systemNode: string | undefined,
): { command: string; dropElectronRunAsNode: boolean } {
  const argv = Array.isArray(args) ? args : []
  const launchesDsh = argv.some((arg) => isDshLaunchArg(arg))
  if (!systemNode || command !== electronPath || !launchesDsh) {
    return { command, dropElectronRunAsNode: false }
  }
  return { command: systemNode, dropElectronRunAsNode: true }
}

/** 打包态或开发态事先放好的 node。必须在第一次拉起 dsh 之前调用。 */
export function configureDshNode(nodePath: string | undefined): void {
  configuredNode = nodePath && existsSync(nodePath) ? nodePath : undefined
  cachedNode = null
}

/**
 * 替换 child_process.spawn。必须调用替换前保存的原函数：
 * 替换之后再读 `child_process.spawn` 会读到自己，子进程根本起不来。
 */
export function createDshSpawnPatch(
  originalSpawn: SpawnLike,
  electronPath: string,
  systemNode: string,
): SpawnLike {
  return (command, args, options) => {
    const argv = isArgList(args) ? args : undefined
    const spawnOptions = isArgList(args) ? options : args
    const rewritten = rewriteDshCommand(command, argv, electronPath, systemNode)
    const next = rewritten.dropElectronRunAsNode
      ? stripElectronRunAsNode(spawnOptions)
      : spawnOptions
    return argv
      ? originalSpawn(rewritten.command, argv, next)
      : originalSpawn(rewritten.command, next)
  }
}

export function resolveSystemNode(): string | undefined {
  if (cachedNode !== null) return cachedNode || undefined
  if (typeof process.versions.electron !== 'string') {
    cachedNode = ''
    return undefined
  }
  const fromEnv = process.env.EAA_NODE
  if (fromEnv && existsSync(fromEnv)) {
    cachedNode = fromEnv
    return fromEnv
  }
  if (configuredNode) {
    cachedNode = configuredNode
    return configuredNode
  }
  const finder = process.platform === 'win32' ? 'where.exe' : 'which'
  try {
    const listed = execFileSync(finder, ['node'], { encoding: 'utf8', windowsHide: true })
    const hit = listed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && existsSync(line) && !isElectronExecutable(line))
    cachedNode = hit ?? ''
    return hit
  } catch {
    cachedNode = ''
    return undefined
  }
}

/**
 * where / which 列出来的是 node 的候选:只排除文件名本身是 Electron 本体的那一行。
 * 不能拿整条路径去比 —— 装在 …\electronics\node.exe 这类目录下的真 node 也会被排除,
 * 于是不装钩子,dsh 起不来。两种分隔符都认,不依赖当前平台的 path.basename。
 */
function isElectronExecutable(path: string): boolean {
  const fileName = path.split(/[\\/]/).pop() ?? ''
  return /^electron(\.exe)?$/i.test(fileName)
}

/** SDK 写死用 process.execPath 起 dsh。在第一次 import SDK 之前换成系统 node。 */
export function installDshNodeSpawnHook(): void {
  if (hooked) return
  const systemNode = resolveSystemNode()
  if (!systemNode) return
  hooked = true
  const electronPath = process.execPath
  const childProcess = require('node:child_process') as typeof import('node:child_process')
  const originalSpawn = childProcess.spawn.bind(childProcess) as SpawnLike
  childProcess.spawn = createDshSpawnPatch(
    originalSpawn,
    electronPath,
    systemNode,
  ) as typeof childProcess.spawn
}

function stripElectronRunAsNode(options: SpawnOptions | undefined): SpawnOptions {
  const env = { ...(options?.env ?? process.env) }
  // Windows 的环境变量不分大小写:小写的 electron_run_as_node 对 Electron 同样生效
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key]
  }
  return { ...options, env }
}
