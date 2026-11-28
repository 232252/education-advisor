// =============================================================
// batch 206 — 随包 Node 能否加载运行时闭包里的原生插件(verify:dsh --dist 的一道门禁)
//
// 缺陷形态:升随包 Node 时,JS 部分有测试盖着,原生插件(.node)却没有 —— 它们是预编译件,
// 跨大版本能不能加载只有真加载一次才知道;dsh --version 不加载它们,所以「dsh 能起来」
// 证明不了。另:按包名 require 不等于加载预编译件(@img/sharp-win32-x64 的 exports 不暴露包根,
// 第一版门禁就在真实产物上栽在这里),所以直接 require .node 文件。
//
// 契约:
//   - 从 dsh-runtime.zip 解出闭包,找出本平台的 .node 预编译件,用随包 Node 逐个加载;
//   - 任一加载失败 / 输出行数不对 → ok=false 并带回原因;一个预编译件都没有 → 也判失败;
//   - 临时目录用完即删;「用哪个 Node 加载」可注入。
// =============================================================

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkNativeAddons, nativeFiles, runProbe } from '../../scripts/lib/dsh-native-check.mjs'
import { writeStoreZip } from '../../scripts/lib/store-zip.mjs'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})
function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function fakeRuntime(entries: Record<string, string>) {
  const dir = tempDir('ea-native-check-')
  const zipPath = join(dir, 'runtime.zip')
  writeStoreZip(
    zipPath,
    Object.entries(entries).map(([name, data]) => ({ name, data: Buffer.from(data) })),
  )
  return { zipPath, dir }
}

// 相对 node_modules 的路径;码位序里 '@' 排在 'n' 前面
const KOFFI = '@koromix/koffi-win32-x64/win32_x64/koffi.node'
const CONPTY = 'node-pty/prebuilds/win32-x64/conpty.node'
const GOOD: Record<string, string> = {
  [`node_modules/${KOFFI}`]: 'fake prebuilt (the runner is injected in these tests)',
  [`node_modules/${CONPTY}`]: 'fake prebuilt',
  'node_modules/@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node': 'other platform',
  'node_modules/node-pty/prebuilds/linux-x64/pty.node': 'other platform',
  'node_modules/plain/index.js': 'not native',
}

describe('nativeFiles', () => {
  it('lists only this platform\'s .node files, in both directory spellings, sorted', () => {
    const { dir } = fakeRuntime(GOOD)
    const root = join(dir, 'nm')
    for (const [name, data] of Object.entries(GOOD)) {
      mkdirSync(dirname(join(root, name)), { recursive: true })
      writeFileSync(join(root, name), data)
    }
    // 这里的根目录是 nm/,所以相对路径带 node_modules/ 前缀
    expect(nativeFiles(root, { platform: 'win32', arch: 'x64' }).map((file) => file.rel)).toEqual([
      `node_modules/${KOFFI}`,
      `node_modules/${CONPTY}`,
    ])
    expect(nativeFiles(root, { platform: 'darwin', arch: 'arm64' }).map((file) => file.rel)).toEqual([
      'node_modules/@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node',
    ])
    expect(nativeFiles(root, { platform: 'win32', arch: 'arm64' })).toEqual([])
    expect(nativeFiles(join(root, 'missing'), { platform: 'win32', arch: 'x64' })).toEqual([])
  })
})

describe('checkNativeAddons', () => {
  const PLATFORM = { platform: 'win32', arch: 'x64' }
  const FAKE_NODE = join(tmpdir(), 'fake-bundled-node')

  it('extracts the closure, hands every native file to the runner and cleans up', () => {
    const { zipPath, dir } = fakeRuntime(GOOD)
    const workDir = join(dir, 'work')
    const seen: { node: string; cwd: string; existing: string[] } = { node: '', cwd: '', existing: [] }
    const result = checkNativeAddons({
      ...PLATFORM,
      runtimeZip: zipPath,
      node: FAKE_NODE,
      workDir,
      run: (node, files, cwd) => {
        seen.node = node
        seen.cwd = cwd
        // 调用运行器时闭包已经解到盘上
        seen.existing = files.filter((file) => existsSync(file.abs)).map((file) => file.rel)
        return files.map((file) => `loaded ${file.rel} (3 exports)`)
      },
    })
    expect(result.ok).toBe(true)
    expect(result.files).toEqual([KOFFI, CONPTY])
    expect(result.detail).toBe(`${KOFFI}, ${CONPTY}`)
    expect(result.lines).toEqual([`loaded ${KOFFI} (3 exports)`, `loaded ${CONPTY} (3 exports)`])
    expect(seen).toEqual({ node: FAKE_NODE, cwd: workDir, existing: [KOFFI, CONPTY] })
    expect(result.workDirRemoved).toBe(true)
    expect(readdirSync(dir)).toEqual(['runtime.zip'])
  })

  it('reports a file that fails to load, with its reason, and still cleans up', () => {
    const { zipPath, dir } = fakeRuntime(GOOD)
    const result = checkNativeAddons({
      ...PLATFORM,
      runtimeZip: zipPath,
      node: FAKE_NODE,
      workDir: join(dir, 'work'),
      run: (_node, files) => [
        `loaded ${files[0].rel} (3 exports)`,
        `FAILED ${files[1].rel} Error: was compiled against a different Node.js version`,
      ],
    })
    expect(result.ok).toBe(false)
    expect(result.files).toEqual([KOFFI, CONPTY])
    expect(result.detail).toBe(`FAILED ${CONPTY} Error: was compiled against a different Node.js version`)
    expect(result.workDirRemoved).toBe(true)
    expect(readdirSync(dir)).toEqual(['runtime.zip'])
  })

  it('does not accept fewer lines than files (a runner that died halfway)', () => {
    const { zipPath, dir } = fakeRuntime(GOOD)
    const result = checkNativeAddons({
      ...PLATFORM,
      runtimeZip: zipPath,
      node: FAKE_NODE,
      workDir: join(dir, 'work'),
      run: (_node, files) => [`loaded ${files[0].rel}`],
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toMatch(/只输出了 1 \/ 2 行/)
    expect(result.workDirRemoved).toBe(true)
  })

  it('fails closed when the closure has no native file for this platform', () => {
    const { zipPath, dir } = fakeRuntime(GOOD)
    const result = checkNativeAddons({
      runtimeZip: zipPath,
      node: FAKE_NODE,
      platform: 'freebsd',
      arch: 'x64',
      workDir: join(dir, 'work'),
      run: () => {
        throw new Error('must not be called')
      },
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toMatch(/原生插件/)
    expect(result.workDirRemoved).toBe(true)
  })

  it('reports a missing archive instead of throwing', () => {
    const dir = tempDir('ea-native-check-')
    const result = checkNativeAddons({ ...PLATFORM, runtimeZip: join(dir, 'nope.zip'), node: FAKE_NODE, workDir: join(dir, 'work') })
    expect(result.ok).toBe(false)
    expect(result.detail).toMatch(/nope\.zip/)
  })
})

describe('runProbe (the real one)', () => {
  // 仓库里现成的 N-API 预编译件:better-sqlite3 为每个平台都带了,纯 Node 能直接加载。
  // 绝对路径:探针进程的 cwd 是临时目录,不在这里解析相对路径。
  const fixture = join(
    import.meta.dirname,
    '../..',
    'node_modules',
    'better-sqlite3',
    'prebuilds',
    `${process.platform}-${process.arch}.node`,
  )

  it.skipIf(!existsSync(fixture))('loads a real prebuilt addon with the given Node', () => {
    const lines = runProbe(process.execPath, [{ abs: fixture, rel: 'better-sqlite3/prebuilds/fixture.node' }], tmpdir())
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^loaded better-sqlite3\/prebuilds\/fixture\.node \(\d+ exports\)$/)
  })

  it.skipIf(!existsSync(fixture))('reports a corrupt addon file as FAILED, not as a crash', () => {
    const dir = tempDir('ea-native-check-')
    const bogus = join(dir, `bogus-${process.platform}-${process.arch}.node`)
    writeFileSync(bogus, 'this is not an addon')
    const lines = runProbe(process.execPath, [{ abs: bogus, rel: 'bogus.node' }], dir)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^FAILED bogus\.node /)
  })

  it('turns a runner that never started into one readable line', () => {
    const lines = runProbe(join(tmpdir(), 'no-such-node-9d41.exe'), [{ abs: 'x', rel: 'x.node' }], tmpdir())
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^FAILED \(probe did not run\) /)
  })
})
