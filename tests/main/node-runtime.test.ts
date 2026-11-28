// =============================================================
// batch 206 — 随包 Node 的版本口径(用户要求:升到最新稳定版)
//
// 缺陷形态:scripts/stage-dsh-node.mjs 只要 vendor/dsh-node 里已有 node 就「already staged」
// 直接复用,不看它是哪个版本 —— 本机那份是 2026-09-30 暂存的 v22.23.2,之后一直被原样
// 打进每个本地包;CI 则是 runner 的 Node 22。两边都低于 dsh 声明的 engines.node >=24.9.0,
// 而此前没有任何校验(verify 脚本头注释写了「随包 node 能离线跑 dsh --version」,实际没有代码)。
//
// 契约:
//   - 版本只有一个钉点 DSH_NODE_VERSION;CI 的 node-version 必须与它相等;
//   - 打包机的 Node 恰好就是钉住的版本 → 复制;否则按官方 SHASUMS256 校验下载;
//   - 暂存文件的版本不等于钉点 → 替换(不再「已暂存就复用」);
//   - 落位后必须真的报出钉住的版本,且满足 dsh 的 engines.node。
// =============================================================

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer, type RequestListener } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DSH_NODE_VERSION,
  downloadToFile,
  extractNodeBinary,
  expectedSha256,
  nodeArchiveBinaryPath,
  nodeArchiveName,
  nodeDownloadUrls,
  parseNodeVersion,
  probeNodeVersion,
  satisfiesNodeRange,
  sha256File,
  stageNodeRuntime,
} from '../../scripts/lib/node-runtime.mjs'
import { buildZip, noise } from './helpers/zip-fixture'

const root = join(import.meta.dirname, '../..')
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ea-node-runtime-'))
  dirs.push(dir)
  return dir
}
const execFileAsync = promisify(execFile)
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

describe('pinned Node archive naming', () => {
  it('names the official archive and the binary inside it for every shipped platform', () => {
    expect(nodeArchiveName('26.13.1', 'win32', 'x64')).toBe('node-v26.13.1-win-x64.zip')
    expect(nodeArchiveName('26.13.1', 'darwin', 'arm64')).toBe('node-v26.13.1-darwin-arm64.tar.gz')
    expect(nodeArchiveName('26.13.1', 'linux', 'x64')).toBe('node-v26.13.1-linux-x64.tar.gz')
    expect(nodeArchiveBinaryPath('26.13.1', 'win32', 'x64')).toBe('node-v26.13.1-win-x64/node.exe')
    expect(nodeArchiveBinaryPath('26.13.1', 'darwin', 'arm64')).toBe('node-v26.13.1-darwin-arm64/bin/node')
    expect(nodeArchiveBinaryPath('26.13.1', 'linux', 'x64')).toBe('node-v26.13.1-linux-x64/bin/node')
  })

  it('refuses a platform or arch Node does not ship, before touching the network', () => {
    expect(() => nodeArchiveName('26.13.1', 'freebsd', 'x64')).toThrow(/freebsd-x64/)
    expect(() => nodeArchiveName('26.13.1', 'win32', 'riscv64')).toThrow(/win32-riscv64/)
  })

  it('builds official URLs, or mirror URLs when a mirror is given', () => {
    expect(nodeDownloadUrls('26.13.1', 'win32', 'x64')).toEqual({
      archive: 'https://nodejs.org/dist/v26.13.1/node-v26.13.1-win-x64.zip',
      shasums: 'https://nodejs.org/dist/v26.13.1/SHASUMS256.txt',
    })
    // 尾部斜杠不变成双斜杠
    expect(nodeDownloadUrls('26.13.1', 'darwin', 'arm64', 'https://npmmirror.com/mirrors/node/')).toEqual({
      archive: 'https://npmmirror.com/mirrors/node/v26.13.1/node-v26.13.1-darwin-arm64.tar.gz',
      shasums: 'https://npmmirror.com/mirrors/node/v26.13.1/SHASUMS256.txt',
    })
  })

  it('the pin is a plain version on the LTS 26 line', () => {
    expect(DSH_NODE_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    const [major, minor, patch] = DSH_NODE_VERSION.split('.').map(Number)
    expect(major).toBe(26)
    expect(parseNodeVersion(`v${DSH_NODE_VERSION}`)).toEqual([major, minor, patch])
  })
})

describe('SHASUMS256 lookup', () => {
  const text = [
    '1111111111111111111111111111111111111111111111111111111111111111  node-v26.13.1-win-x64-7z',
    '2222222222222222222222222222222222222222222222222222222222222222  node-v26.13.1-win-x64-exe',
    '3333333333333333333333333333333333333333333333333333333333333333  node-v26.13.1-win-x64-msi',
    '4444444444444444444444444444444444444444444444444444444444444444  node-v26.13.1-win-x64.zip',
    '',
  ].join('\r\n')

  it('returns the hash of exactly that file (CRLF tolerated)', () => {
    expect(expectedSha256(text, 'node-v26.13.1-win-x64.zip')).toBe(
      '4444444444444444444444444444444444444444444444444444444444444444',
    )
  })

  it('does not match a suffix of another file name, and fails when the file is absent', () => {
    expect(() => expectedSha256(text, 'x64.zip')).toThrow(/x64\.zip/)
    expect(() => expectedSha256(text, 'node-v26.13.1-linux-x64.tar.gz')).toThrow(/linux-x64/)
  })
})

describe('engines range', () => {
  it('accepts the comparators dsh uses and rejects what it cannot read', () => {
    expect(satisfiesNodeRange('v26.13.1', '>=24.9.0')).toBe(true)
    expect(satisfiesNodeRange('v22.23.2', '>=24.9.0')).toBe(false)
    expect(satisfiesNodeRange('v24.9.0', '>=24.9.0')).toBe(true)
    expect(satisfiesNodeRange('v26.13.1\n', '>=24.9.0')).toBe(true)
    expect(satisfiesNodeRange('26.13.1', '>=24.9.0 <27')).toBe(true)
    expect(satisfiesNodeRange('v27.0.0', '>=24.9.0 <27')).toBe(false)
    expect(satisfiesNodeRange('v22.0.0', '>=20 <23 || >=24.9.0')).toBe(true)
    expect(satisfiesNodeRange('v23.5.0', '>=20 <23 || >=24.9.0')).toBe(false)
    expect(satisfiesNodeRange('v26.13.1', '=26.13.1')).toBe(true)
    expect(satisfiesNodeRange('v26.13.1', '26.13.1')).toBe(true)
    expect(satisfiesNodeRange('v26.13.1', '>26.13.1')).toBe(false)
    // 读不懂就报错(fail closed),不要猜
    expect(() => satisfiesNodeRange('v26.13.1', '^24')).toThrow(/engines/)
    expect(() => satisfiesNodeRange('v26.13.1', '24.x')).toThrow(/engines/)
    expect(() => satisfiesNodeRange('v26.13.1', '')).toThrow(/engines/)
    expect(() => satisfiesNodeRange('not-a-version', '>=24.9.0')).toThrow(/版本/)
  })

  it('parses the output of node --version', () => {
    expect(parseNodeVersion('v26.13.1\n')).toEqual([26, 13, 1])
    expect(() => parseNodeVersion('26.13.1')).not.toThrow()
    expect(() => parseNodeVersion('v26')).toThrow(/版本/)
  })
})

describe('sha256File', () => {
  it('matches createHash over the whole file', async () => {
    const dir = tempDir()
    const file = join(dir, 'bin')
    const data = Buffer.alloc(300_000)
    for (let i = 0; i < data.length; i++) data[i] = (i * 7 + 3) & 0xff
    writeFileSync(file, data)
    expect(await sha256File(file)).toBe(sha256(data))
  })
})

describe('downloadToFile', () => {
  async function serve(handler: RequestListener) {
    const server = createServer(handler)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    return {
      url: (p: string) => `http://127.0.0.1:${port}${p}`,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    }
  }

  it('streams the body to the destination and leaves no .part behind', async () => {
    const body = Buffer.alloc(200_000, 9)
    const s = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(body)
    })
    try {
      const dest = join(tempDir(), 'node-v26.13.1-win-x64.zip')
      await downloadToFile(s.url('/archive'), dest)
      expect(readFileSync(dest).equals(body)).toBe(true)
      expect(existsSync(`${dest}.part`)).toBe(false)
    } finally {
      await s.close()
    }
  })

  it('fails on a non-2xx status and leaves no half file', async () => {
    const s = await serve((_req, res) => {
      res.writeHead(503)
      res.end('later')
    })
    try {
      const dir = tempDir()
      const dest = join(dir, 'SHASUMS256.txt')
      await expect(downloadToFile(s.url('/missing'), dest)).rejects.toThrow(/503/)
      expect(readdirSync(dir)).toEqual([])
    } finally {
      await s.close()
    }
  })

  it('a stalled download times out with a mirror hint and leaves no .part behind', async () => {
    // 本机实测:nodejs.org 直连 5 分钟没下完 40MB,原来只会抛一行 TimeoutError,看不出该怎么办
    const s = await serve((_req, res) => {
      res.writeHead(200)
      res.write('half')
      // 不结束响应:连接一直挂着
    })
    try {
      const dir = tempDir()
      const dest = join(dir, 'node-v26.13.1-win-x64.zip')
      await expect(downloadToFile(s.url('/slow'), dest, { timeoutMs: 500 })).rejects.toThrow(
        /没下完.*NODE_MIRROR=https:\/\/npmmirror\.com\/mirrors\/node/s,
      )
      expect(readdirSync(dir)).toEqual([])
    } finally {
      await s.close()
    }
  })
})

describe('stageNodeRuntime', () => {
  const PIN = `v${DSH_NODE_VERSION}`
  const ARCHIVE = nodeArchiveName(DSH_NODE_VERSION, 'win32', 'x64')
  const GOOD = `FAKE NODE ${DSH_NODE_VERSION}`

  /** shasumsBytes:校验文件声称的归档内容,默认与实际下载到的一致;两者不同 = 下载物被篡改 / 损坏。 */
  function harness(
    opts: { running?: string; archiveBytes?: Buffer; shasumsBytes?: Buffer; extracted?: string } = {},
  ) {
    const dir = tempDir()
    const destDir = join(dir, 'dest')
    const cacheDir = join(dir, 'cache')
    const archiveBytes = opts.archiveBytes ?? Buffer.from(`official archive ${DSH_NODE_VERSION}`)
    const shasums = `${sha256(opts.shasumsBytes ?? archiveBytes)}  ${ARCHIVE}\n`
    const calls = { download: [] as string[], extract: 0 }
    const runningPath = join(dir, 'running-node.exe')
    writeFileSync(runningPath, opts.running === undefined ? 'FAKE NODE 26.3.0' : `FAKE NODE ${opts.running}`)
    const stage = (extra: object = {}) =>
      stageNodeRuntime({
        destDir,
        cacheDir,
        platform: 'win32',
        arch: 'x64',
        runningNode: { path: runningPath, version: opts.running === undefined ? 'v26.3.0' : `v${opts.running}` },
        download: async (url: string, dest: string) => {
          calls.download.push(url)
          writeFileSync(dest, url.endsWith('SHASUMS256.txt') ? shasums : archiveBytes)
        },
        extract: async ({ workDir }: { workDir: string }) => {
          calls.extract += 1
          mkdirSync(workDir, { recursive: true })
          const file = join(workDir, 'node.exe')
          writeFileSync(file, opts.extracted ?? GOOD)
          return file
        },
        probe: (binary: string) => {
          const text = readFileSync(binary, 'utf8')
          const m = text.match(/FAKE NODE (\d+\.\d+\.\d+)/)
          return m ? `v${m[1]}` : ''
        },
        log: () => {},
        ...extra,
      })
    const binary = join(destDir, 'node.exe')
    return { dir, destDir, cacheDir, binary, stage, calls }
  }

  it('keeps a staged binary that already reports the pinned version (no download, no extract)', async () => {
    const h = harness()
    mkdirSync(h.destDir, { recursive: true })
    writeFileSync(h.binary, GOOD)
    const result = await h.stage()
    expect(result).toEqual({ version: DSH_NODE_VERSION, source: 'staged', binary: h.binary })
    expect(h.calls.download).toEqual([])
    expect(h.calls.extract).toBe(0)
  })

  it('copies the running Node when it already is the pinned version (the CI path)', async () => {
    const h = harness({ running: DSH_NODE_VERSION })
    const result = await h.stage()
    expect(result.source).toBe('running-node')
    expect(readFileSync(h.binary, 'utf8')).toBe(GOOD)
    expect(h.calls.download).toEqual([])
  })

  it('replaces a stale staged binary even when the running Node differs (downloads the pinned version)', async () => {
    // 这就是本机的情形:vendor/dsh-node 里躺着 09-30 暂存的 v22.23.2
    const h = harness()
    mkdirSync(h.destDir, { recursive: true })
    writeFileSync(h.binary, 'FAKE NODE 22.23.2')
    const result = await h.stage()
    expect(result.source).toBe('download')
    expect(readFileSync(h.binary, 'utf8')).toBe(GOOD)
    expect(h.calls.download).toEqual([
      `https://nodejs.org/dist/v${DSH_NODE_VERSION}/SHASUMS256.txt`,
      `https://nodejs.org/dist/v${DSH_NODE_VERSION}/${ARCHIVE}`,
    ])
  })

  it('reuses a cached archive whose checksum still matches instead of downloading again', async () => {
    const h = harness({ running: '26.3.0' })
    await h.stage()
    expect(h.calls.download).toHaveLength(2)
    rmSync(h.binary)
    await h.stage()
    expect(h.calls.download).toHaveLength(2)
    expect(h.calls.extract).toBe(2)
    expect(readFileSync(h.binary, 'utf8')).toBe(GOOD)
  })

  it('refuses an archive whose checksum does not match and leaves no staged binary behind', async () => {
    // 下载到的归档被篡改 / 损坏:校验文件说的不是它
    const h = harness({
      archiveBytes: Buffer.from('tampered archive'),
      shasumsBytes: Buffer.from(`official archive ${DSH_NODE_VERSION}`),
    })
    await expect(h.stage()).rejects.toThrow(/SHA-256/)
    expect(existsSync(h.binary)).toBe(false)
    const cacheFiles: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name)
        if (statSync(full).isDirectory()) walk(full)
        else cacheFiles.push(full.slice(h.cacheDir.length + 1))
      }
    }
    walk(h.cacheDir)
    // 坏归档不能留在缓存里冒充「已校验」:缓存里只剩校验文件,下次重新下载归档
    expect(cacheFiles).toEqual([join(ARCHIVE.replace(/.zip$/, ''), 'SHASUMS256.txt')])
  })

  it('fails when the extracted binary does not report the pinned version, and leaves nothing behind', async () => {
    const h = harness({ extracted: 'FAKE NODE 99.0.0' })
    await expect(h.stage()).rejects.toThrow(DSH_NODE_VERSION)
    expect(existsSync(h.binary)).toBe(false)
    expect(existsSync(`${h.binary}.staging`)).toBe(false)
  })

  it('refuses an unsupported platform before any download', async () => {
    const h = harness()
    await expect(h.stage({ platform: 'sunos' })).rejects.toThrow(/sunos-x64/)
    expect(h.calls.download).toEqual([])
  })

  it('the real probe reads `node --version` output', () => {
    expect(probeNodeVersion(process.execPath)).toBe(process.version)
  })
})

describe('extractNodeBinary (the real one, on the Node running the tests)', () => {
  const EXE = noise(400_000)
  const walk = (dir: string): string[] => {
    const files: string[] = []
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) files.push(...walk(full))
      else files.push(full)
    }
    return files
  }

  it('win32: inflates only node.exe out of the official zip layout', async () => {
    // 回归:此前这里用 extract-zip,它在 Node 26 上解 DEFLATE 条目时挂死;
    // 再之前的一版测试里解压是替身,所以没抓到 —— 这一例必须走真实解压。
    const dir = tempDir()
    const member = nodeArchiveBinaryPath(DSH_NODE_VERSION, 'win32', 'x64')
    const root = dirname(member)
    const archivePath = join(dir, nodeArchiveName(DSH_NODE_VERSION, 'win32', 'x64'))
    writeFileSync(
      archivePath,
      buildZip([
        { name: `${root}/CHANGELOG.md`, data: noise(60_000), method: 8 },
        { name: member, data: EXE, method: 8 },
        { name: `${root}/node_modules/npm/README`, data: noise(50_000), method: 8 },
      ]),
    )
    const workDir = join(dir, 'extract')
    const binary = await extractNodeBinary({
      archivePath,
      version: DSH_NODE_VERSION,
      platform: 'win32',
      arch: 'x64',
      workDir,
    })
    expect(binary).toBe(join(workDir, ...member.split('/')))
    expect(readFileSync(binary).equals(EXE)).toBe(true)
    // 只落可执行文件:官方包两千多个文件不占盘
    expect(walk(workDir)).toEqual([binary])
  })

  it('darwin / linux: takes bin/node out of the official tarball layout and nothing else', async () => {
    const dir = tempDir()
    const root = `node-v${DSH_NODE_VERSION}-linux-x64`
    mkdirSync(join(dir, 'src', root, 'bin'), { recursive: true })
    mkdirSync(join(dir, 'src', root, 'lib', 'node_modules'), { recursive: true })
    writeFileSync(join(dir, 'src', root, 'bin', 'node'), EXE)
    writeFileSync(join(dir, 'src', root, 'lib', 'node_modules', 'junk.js'), 'module.exports = 1')
    const archivePath = join(dir, `${root}.tar.gz`)
    // 相对路径调用:Git Bash 的 GNU tar 会把 `C:...` 当成远程主机名
    await execFileAsync('tar', ['-czf', `${root}.tar.gz`, '-C', 'src', root], { cwd: dir })
    const workDir = join(dir, 'extract')
    const binary = await extractNodeBinary({
      archivePath,
      version: DSH_NODE_VERSION,
      platform: 'linux',
      arch: 'x64',
      workDir,
    })
    expect(binary).toBe(join(workDir, root, 'bin', 'node'))
    expect(readFileSync(binary).equals(EXE)).toBe(true)
    expect(existsSync(join(workDir, root, 'lib'))).toBe(false)
  })

  it('rejects when the archive does not hold the binary', async () => {
    const dir = tempDir()
    const archivePath = join(dir, nodeArchiveName(DSH_NODE_VERSION, 'win32', 'x64'))
    writeFileSync(archivePath, buildZip([{ name: 'node-v26.13.1-win-x64/README.md', data: EXE }]))
    await expect(
      extractNodeBinary({
        archivePath,
        version: DSH_NODE_VERSION,
        platform: 'win32',
        arch: 'x64',
        workDir: join(dir, 'extract'),
      }),
    ).rejects.toThrow(/node.exe/)
  })
})

describe('pinned Node wiring', () => {
  it('every workflow runs on exactly the pinned Node', () => {
    for (const file of ['ci.yml', 'release.yml', 'privacy-gate.yml']) {
      const text = readFileSync(join(root, '.github', 'workflows', file), 'utf8')
      const versions = [...text.matchAll(/node-version:\s*['"]?([\d.]+)['"]?/g)].map((m) => m[1])
      expect(versions.length, file).toBeGreaterThan(0)
      expect(versions, file).toEqual(versions.map(() => DSH_NODE_VERSION))
      const matrix = text.match(/node:\s*\[([^\]]*)\]/)
      if (matrix) expect(matrix[1].replace(/['"\s]/g, '')).toBe(DSH_NODE_VERSION)
    }
  })

  it('package.json engines, the pin and the installed dsh agree', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { engines?: { node?: string } }
    const dsh = JSON.parse(
      readFileSync(join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8'),
    ) as { engines?: { node?: string } }
    expect(typeof dsh.engines?.node).toBe('string')
    expect(satisfiesNodeRange(`v${DSH_NODE_VERSION}`, dsh.engines!.node!)).toBe(true)
    expect(satisfiesNodeRange(`v${DSH_NODE_VERSION}`, pkg.engines!.node!)).toBe(true)
    // engines 的下限不低于 dsh 自己声明的下限,否则 `npm install` 会放过一个跑不了 dsh 的 Node
    expect(satisfiesNodeRange('v22.23.2', pkg.engines!.node!)).toBe(false)
  })

  it('the stage script and the packaged-tree verifier both use the shared module', () => {
    const stage = readFileSync(join(root, 'scripts', 'stage-dsh-node.mjs'), 'utf8')
    expect(stage).toContain('stageNodeRuntime(')
    expect(stage).toContain('satisfiesNodeRange(')
    expect(stage).toContain('bootsDsh(')
    const verify = readFileSync(join(root, 'scripts', 'verify-dsh-package.mjs'), 'utf8')
    expect(verify).toContain('DSH_NODE_VERSION')
    expect(verify).toContain('probeNodeVersion(')
  })
})
