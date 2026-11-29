// =============================================================
// batch 270 — dsh-node(用系统 node 起 dsh 的那层替换)的行为测试
//
// 此前只有 rewriteDshCommand 的 4 例与 createDshSpawnPatch 的 1 例:去哪找系统 node
// (EAA_NODE / 随包的 node / PATH)、找不到时的缓存、装钩子的幂等与「没有 node 就不装」都没盖到。
// 顺带照出的两处:
//   ① PATH 里找 node 时用「整条路径含 electron」排除 Electron 本体 —— 装在
//      …\electronics\node.exe 这类目录下的真 node 也被排除,于是不装钩子,dsh 起不来;
//   ② 去掉 ELECTRON_RUN_AS_NODE 只认大写;Windows 的环境变量不分大小写,小写的照样生效。
// =============================================================

import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({
  files: new Set<string>(),
  finder: { output: '', fail: false, calls: [] as string[][] },
}))

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: (p: string) => world.files.has(p),
}))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: (cmd: string, args: string[]) => {
    world.finder.calls.push([cmd, ...args])
    if (world.finder.fail) throw new Error('command not found')
    return world.finder.output
  },
}))

type DshNode = typeof import('../../src/main/services/dsh/dsh-node')

/** 每个用例一份干净的模块(模块里有缓存与「已装钩子」的状态) */
async function fresh(): Promise<DshNode> {
  vi.resetModules()
  return import('../../src/main/services/dsh/dsh-node')
}

const ENV_NODE = 'X:/from-env/node.exe'
const PACKAGED_NODE = 'X:/resources/dsh-node/node.exe'
const ELECTRON = 'X:/app/electron.exe'
const DSH_BIN = 'X:/app/node_modules/@deepseek-ai/dsh/lib/bin.js'

/** 模块里的钩子用的是 require('node:child_process')(真实模块对象,不经 vitest 的替身) */
const realChildProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
const realSpawn = realChildProcess.spawn

function asElectron(version: string | undefined) {
  const versions = process.versions as Record<string, string | undefined>
  if (version === undefined) delete versions.electron
  else versions.electron = version
}

beforeEach(() => {
  world.files.clear()
  world.finder.output = ''
  world.finder.fail = false
  world.finder.calls.length = 0
  delete process.env.EAA_NODE
  delete process.env.ELECTRON_RUN_AS_NODE
  asElectron(undefined)
})
afterEach(() => {
  realChildProcess.spawn = realSpawn
  vi.unstubAllGlobals()
  delete process.env.EAA_NODE
  delete process.env.ELECTRON_RUN_AS_NODE
  asElectron(undefined)
})

describe('resolveSystemNode — 去哪找系统 node', () => {
  it('不在 Electron 里(开发态的纯 node):直接算没有,不去搜', async () => {
    const mod = await fresh()
    expect(mod.resolveSystemNode()).toBeUndefined()
    expect(world.finder.calls).toHaveLength(0)
  })

  it('EAA_NODE 指向存在的文件:最优先,压过随包的 node', async () => {
    asElectron('45.0.0')
    world.files.add(ENV_NODE)
    world.files.add(PACKAGED_NODE)
    process.env.EAA_NODE = ENV_NODE
    const mod = await fresh()
    mod.configureDshNode(PACKAGED_NODE)
    expect(mod.resolveSystemNode()).toBe(ENV_NODE)
  })

  it('EAA_NODE 指向的文件不存在:当没设,用随包 / 开发态放好的 node', async () => {
    asElectron('45.0.0')
    world.files.add(PACKAGED_NODE)
    process.env.EAA_NODE = 'X:/gone/node.exe'
    const mod = await fresh()
    mod.configureDshNode(PACKAGED_NODE)
    expect(mod.resolveSystemNode()).toBe(PACKAGED_NODE)
    expect(world.finder.calls).toHaveLength(0)
  })

  it('configureDshNode 给的路径不存在:当没配,继续往下找', async () => {
    asElectron('45.0.0')
    const mod = await fresh()
    mod.configureDshNode('X:/not-installed/node.exe')
    expect(mod.resolveSystemNode()).toBeUndefined()
    expect(world.finder.calls).toHaveLength(1)
  })

  it('都没有就去 PATH 里找(where / which node):跳过文件名是 electron 的那一行(两种分隔符都认)', async () => {
    asElectron('45.0.0')
    const found = '/usr/local/bin/node'
    world.files.add(found)
    world.files.add('C:\\tools\\electron.exe')
    world.files.add('/opt/electron/dist/electron')
    world.finder.output = `C:\\tools\\electron.exe\r\n/opt/electron/dist/electron\r\n${found}\r\n`
    const mod = await fresh()
    expect(mod.resolveSystemNode()).toBe(found)
    expect(world.finder.calls).toHaveLength(1)
    expect(world.finder.calls[0][1]).toBe('node')
  })

  it('路径里带 electron 字样(比如装在 …\\electronics\\node.exe)不影响:只看文件名', async () => {
    asElectron('45.0.0')
    for (const found of ['C:\\Users\\electronics\\node.exe', '/home/electronics/node']) {
      world.files.add(found)
      world.finder.output = `${found}\n`
      const mod = await fresh()
      expect(mod.resolveSystemNode(), found).toBe(found)
    }
  })

  it('列表里的路径实际不存在:跳过,算没找到', async () => {
    asElectron('45.0.0')
    world.finder.output = 'X:/ghost/node.exe\n'
    const mod = await fresh()
    expect(mod.resolveSystemNode()).toBeUndefined()
  })

  it('找不到(where / which 报错):算没有,并且记住,不反复去搜', async () => {
    asElectron('45.0.0')
    world.finder.fail = true
    const mod = await fresh()
    expect(mod.resolveSystemNode()).toBeUndefined()
    expect(mod.resolveSystemNode()).toBeUndefined()
    expect(world.finder.calls).toHaveLength(1)
  })

  it('找到了也记住:第二次不再去搜', async () => {
    asElectron('45.0.0')
    world.files.add(PACKAGED_NODE)
    world.finder.output = `${PACKAGED_NODE}\n`
    const mod = await fresh()
    expect(mod.resolveSystemNode()).toBe(PACKAGED_NODE)
    expect(mod.resolveSystemNode()).toBe(PACKAGED_NODE)
    expect(world.finder.calls).toHaveLength(1)
  })

  it('configureDshNode 会清掉上一次的结论(没找到 → 放好了 node)', async () => {
    asElectron('45.0.0')
    world.finder.fail = true
    const mod = await fresh()
    expect(mod.resolveSystemNode()).toBeUndefined()
    world.files.add(PACKAGED_NODE)
    mod.configureDshNode(PACKAGED_NODE)
    expect(mod.resolveSystemNode()).toBe(PACKAGED_NODE)
  })
})

describe('createDshSpawnPatch — 替换后的 spawn', () => {
  type Seen = Array<{ command: string; args?: readonly string[]; options?: unknown }>
  function recorder(seen: Seen) {
    return (command: string, args?: readonly string[] | object, options?: object) => {
      seen.push({
        command,
        ...(Array.isArray(args) ? { args } : {}),
        options: Array.isArray(args) ? options : args,
      })
      return { pid: 1 }
    }
  }

  it('(command, options) 形态:选项不会被当成参数表,原样交给原函数', async () => {
    const mod = await fresh()
    const seen: Seen = []
    const patched = mod.createDshSpawnPatch(recorder(seen), ELECTRON, PACKAGED_NODE)
    const options = { cwd: 'x' }
    patched(ELECTRON, options)
    expect(seen).toEqual([{ command: ELECTRON, options }])
    expect(seen[0].options).toBe(options)
  })

  it('改写后选项里没给 env:继承当前进程的 env,并去掉 ELECTRON_RUN_AS_NODE', async () => {
    const mod = await fresh()
    process.env.ELECTRON_RUN_AS_NODE = '1'
    const seen: Seen = []
    const patched = mod.createDshSpawnPatch(recorder(seen), ELECTRON, PACKAGED_NODE)
    patched(ELECTRON, [DSH_BIN])
    expect(seen[0].command).toBe(PACKAGED_NODE)
    const env = (seen[0].options as { env: NodeJS.ProcessEnv }).env
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.PATH).toBe(process.env.PATH)
  })

  it('env 键名不分大小写:electron_run_as_node 也去掉(Windows 的环境变量就是这样)', async () => {
    const mod = await fresh()
    const seen: Seen = []
    const patched = mod.createDshSpawnPatch(recorder(seen), ELECTRON, PACKAGED_NODE)
    patched(ELECTRON, [DSH_BIN], { env: { electron_run_as_node: '1', PATH: 'x' } })
    expect((seen[0].options as { env: NodeJS.ProcessEnv }).env).toEqual({ PATH: 'x' })
  })

  it('不改写的调用透传:env 里有 ELECTRON_RUN_AS_NODE 也不动', async () => {
    const mod = await fresh()
    const seen: Seen = []
    const patched = mod.createDshSpawnPatch(recorder(seen), ELECTRON, PACKAGED_NODE)
    const options = { env: { ELECTRON_RUN_AS_NODE: '1' } }
    patched(ELECTRON, ['--version'], options)
    expect(seen).toEqual([{ command: ELECTRON, args: ['--version'], options }])
    expect(seen[0].options).toBe(options)
  })

  it('改写不动调用方给的选项对象', async () => {
    const mod = await fresh()
    const seen: Seen = []
    const patched = mod.createDshSpawnPatch(recorder(seen), ELECTRON, PACKAGED_NODE)
    const options = { env: { ELECTRON_RUN_AS_NODE: '1', PATH: 'x' } }
    patched(ELECTRON, [DSH_BIN], options)
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect((seen[0].options as { env: NodeJS.ProcessEnv }).env).toEqual({ PATH: 'x' })
  })
})

describe('rewriteDshCommand 补', () => {
  it('命令不是当前进程的可执行文件(已经是 node 在起 dsh):不改', async () => {
    const mod = await fresh()
    expect(mod.rewriteDshCommand(PACKAGED_NODE, [DSH_BIN], ELECTRON, PACKAGED_NODE)).toEqual({
      command: PACKAGED_NODE,
      dropElectronRunAsNode: false,
    })
  })

  it('args 不是数组(只有选项):不改', async () => {
    const mod = await fresh()
    expect(mod.rewriteDshCommand(ELECTRON, { cwd: 'x' }, ELECTRON, PACKAGED_NODE)).toEqual({
      command: ELECTRON,
      dropElectronRunAsNode: false,
    })
  })
})

describe('installDshNodeSpawnHook — 装钩子', () => {
  beforeEach(() => {
    // 模块里写的是 require('node:child_process'):给它一个真的 require,拿到真实的内置模块对象
    vi.stubGlobal('require', createRequire(import.meta.url))
  })

  it('没有系统 node:不装;之后放好了 node 再调用能装上', async () => {
    asElectron('45.0.0')
    world.finder.fail = true
    const mod = await fresh()
    mod.installDshNodeSpawnHook()
    expect(realChildProcess.spawn).toBe(realSpawn)

    world.files.add(PACKAGED_NODE)
    mod.configureDshNode(PACKAGED_NODE)
    mod.installDshNodeSpawnHook()
    expect(realChildProcess.spawn).not.toBe(realSpawn)
  })

  it('重复调用只装一层', async () => {
    asElectron('45.0.0')
    world.files.add(PACKAGED_NODE)
    const mod = await fresh()
    mod.configureDshNode(PACKAGED_NODE)
    mod.installDshNodeSpawnHook()
    const once = realChildProcess.spawn
    mod.installDshNodeSpawnHook()
    expect(realChildProcess.spawn).toBe(once)
    expect(once).not.toBe(realSpawn)
  })

  it('装上之后:SDK 用 process.execPath 起 dsh → 实际用系统 node、去掉 ELECTRON_RUN_AS_NODE;其它子进程原样', async () => {
    asElectron('45.0.0')
    world.files.add(PACKAGED_NODE)
    const mod = await fresh()
    mod.configureDshNode(PACKAGED_NODE)
    const seen: Array<{ command: string; args?: readonly string[]; options?: unknown }> = []
    const fakeOriginal = (
      command: string,
      args?: readonly string[] | object,
      options?: object,
    ) => {
      seen.push({
        command,
        ...(Array.isArray(args) ? { args } : {}),
        options: Array.isArray(args) ? options : args,
      })
      return { pid: 1 }
    }
    realChildProcess.spawn = fakeOriginal as typeof realSpawn

    mod.installDshNodeSpawnHook()
    realChildProcess.spawn(process.execPath, [DSH_BIN, '--profile', 'sdk'], {
      env: { ELECTRON_RUN_AS_NODE: '1', PATH: 'x' },
    })
    realChildProcess.spawn('cmd', ['/c', 'echo'], { shell: false })

    expect(seen).toEqual([
      { command: PACKAGED_NODE, args: [DSH_BIN, '--profile', 'sdk'], options: { env: { PATH: 'x' } } },
      { command: 'cmd', args: ['/c', 'echo'], options: { shell: false } },
    ])
  })
})
