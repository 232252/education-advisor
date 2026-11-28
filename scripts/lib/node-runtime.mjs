// scripts/lib/node-runtime.mjs — 随包 Node 的版本口径(单一钉点 + 暂存 + 校验)
//
// dsh 拒绝 Electron 内置运行时的指纹,打包后要用 resources/dsh-node 里的独立 node 启动。
// 这个 node 此前取「打包机上现成的」:stage-dsh-node 只要 vendor/dsh-node 里已有文件就
// 「already staged」直接复用,不看版本 —— 本机那份是 2026-09-30 暂存的 v22.23.2,CI 是
// runner 的 Node 22;两边都低于 dsh 声明的 engines.node >=24.9.0,而且此前没有任何校验。
//
// 现在(batch206):
//   - 版本只有一个钉点 DSH_NODE_VERSION。升 Node 只改这里与 CI 的 node-version,
//     tests/main/node-runtime.test.ts 守住两者相等;
//   - 打包机的 Node 恰好就是钉住的版本 → 复制(CI 走这条,不依赖网络);
//     否则从官方发行目录(或 NODE_MIRROR)下载同一版本,按 SHASUMS256.txt 校验后解出可执行文件;
//   - 暂存文件的版本不等于钉点 → 替换;落位后必须真的报出钉住的版本;
//   - 钉住的版本必须满足 dsh 的 engines.node,且能离线拉起 dsh --version(stage-dsh-node.mjs)。
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { readZipEntry } from './store-zip.mjs'

const execFileAsync = promisify(execFile)

/** 随包 Node 版本:26 是当前的 LTS 线(Lithium)。升级时同步 .github/workflows 的 node-version。 */
export const DSH_NODE_VERSION = '26.13.1'
export const NODE_DIST_MIRROR = 'https://nodejs.org/dist'

/** 平台-架构 → 官方发行包形态与可执行文件在归档里的位置。没有的就不随包(直接失败)。 */
const ARCHIVES = new Map([
  ['win32-x64', { ext: 'zip', binary: 'node.exe' }],
  ['win32-arm64', { ext: 'zip', binary: 'node.exe' }],
  ['darwin-x64', { ext: 'tar.gz', binary: 'bin/node' }],
  ['darwin-arm64', { ext: 'tar.gz', binary: 'bin/node' }],
  ['linux-x64', { ext: 'tar.gz', binary: 'bin/node' }],
  ['linux-arm64', { ext: 'tar.gz', binary: 'bin/node' }],
])

function archiveLayout(version, platform, arch) {
  const spec = ARCHIVES.get(`${platform}-${arch}`)
  if (!spec) {
    throw new Error(`Node 官方发行目录没有 ${platform}-${arch} 的包,无法为它暂存 dsh 运行时`)
  }
  // 官方文件名里 Windows 写作 win(node-v26.13.1-win-x64.zip),不是 process.platform 的 win32
  const prefix = `node-v${version}-${platform === 'win32' ? 'win' : platform}-${arch}`
  return { ...spec, archive: `${prefix}.${spec.ext}`, member: `${prefix}/${spec.binary}` }
}

export function nodeArchiveName(version, platform, arch) {
  return archiveLayout(version, platform, arch).archive
}

export function nodeArchiveBinaryPath(version, platform, arch) {
  return archiveLayout(version, platform, arch).member
}

/** 官方地址;给 mirror(或环境变量 NODE_MIRROR)时换成镜像,例如 https://npmmirror.com/mirrors/node */
export function nodeDownloadUrls(version, platform, arch, mirror = process.env.NODE_MIRROR || NODE_DIST_MIRROR) {
  const base = `${String(mirror).replace(/\/+$/, '')}/v${version}`
  return {
    archive: `${base}/${nodeArchiveName(version, platform, arch)}`,
    shasums: `${base}/SHASUMS256.txt`,
  }
}

/** 从 SHASUMS256.txt 里取某个文件名的校验值;只认完整文件名,不做前缀/后缀匹配。 */
export function expectedSha256(shasumsText, fileName) {
  for (const line of String(shasumsText).split(/\r?\n/)) {
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/)
    if (match && match[2] === fileName) return match[1].toLowerCase()
  }
  throw new Error(`SHASUMS256.txt 里没有 ${fileName}`)
}

/** `node --version` 的输出("v26.13.1")或裸版本号 → [major, minor, patch]。 */
export function parseNodeVersion(text) {
  const match = String(text)
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/)
  if (!match) throw new Error(`不是 Node 版本号: ${JSON.stringify(String(text).trim())}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function comparatorVersion(text) {
  const match = text.match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/)
  return match ? [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)] : null
}

function compareTriple(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return Math.sign(a[i] - b[i])
  }
  return 0
}

/**
 * 最小语义化范围判断,只认 `>= <= > < =` 与 `||`(dsh 用的是 ">=24.9.0")。
 * 读不懂的写法直接抛错(fail closed):宁可打包失败,也不要猜错把不满足的 Node 放进包里。
 */
export function satisfiesNodeRange(version, range) {
  const have = parseNodeVersion(version)
  const text = String(range).trim()
  if (!text) throw new Error(`读不懂 engines.node: ${JSON.stringify(range)}`)
  return text.split('||').some((alternative) => {
    const comparators = alternative.trim().split(/\s+/).filter(Boolean)
    if (comparators.length === 0) throw new Error(`读不懂 engines.node: ${JSON.stringify(range)}`)
    return comparators.every((comparator) => {
      const match = comparator.match(/^(>=|<=|>|<|=)?\s*(.+)$/)
      const operator = match[1] ?? '='
      const want = comparatorVersion(match[2])
      if (!want) {
        throw new Error(`读不懂 engines.node 里的 ${comparator}(只支持 >= <= > < = 与 ||)`)
      }
      const order = compareTriple(have, want)
      if (operator === '>=') return order >= 0
      if (operator === '<=') return order <= 0
      if (operator === '>') return order > 0
      if (operator === '<') return order < 0
      return order === 0
    })
  })
}

export async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * 下载到 dest:先写 <dest>.part 再改名,失败时不留半份文件(没有断点续传,半份只会误导)。
 * 超时 / 被中断时报错里带镜像提示:nodejs.org 直连在国内可能几分钟都下不完 40MB。
 */
export async function downloadToFile(url, dest, { timeoutMs = 300_000, fetchImpl = fetch } = {}) {
  const part = `${dest}.part`
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`下载失败 HTTP ${response.status}: ${url}`)
    }
    rmSync(part, { force: true })
    await pipeline(Readable.fromWeb(response.body), createWriteStream(part))
    renameSync(part, dest)
  } catch (error) {
    rmSync(part, { force: true })
    if (wasAborted(error)) {
      throw new Error(
        `下载失败(${Math.round(timeoutMs / 1000)}s 内没下完,或被中断): ${url}` +
          '。官方源慢时可设 NODE_MIRROR=https://npmmirror.com/mirrors/node 走国内镜像',
        { cause: error },
      )
    }
    throw error
  }
}

function wasAborted(error) {
  for (let at = error; at && typeof at === 'object'; at = at.cause) {
    if (at.name === 'TimeoutError' || at.name === 'AbortError') return true
  }
  return false
}

/**
 * 从官方归档里只取出可执行文件,返回它的路径(不把整包几千个文件解出来)。
 * Windows 的 zip 走 store-zip.mjs 的读取器(同步解压 + CRC-32 核对),不用 extract-zip:
 * 它底下的 yauzl 2.10.0 在 Node 26 上解 DEFLATE 条目时不出数据(Node 22 / 24 正常)。
 * macOS / Linux 的 tar.gz 用系统 tar 只抽 bin/node。归档按「所在目录 + 文件名」传:
 * GNU tar 会把 `C:...` 当成远程主机名(host:path),带盘符的绝对路径在它会直接失败。
 */
export async function extractNodeBinary({ archivePath, version, platform, arch, workDir }) {
  const member = nodeArchiveBinaryPath(version, platform, arch)
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  const extracted = join(workDir, ...member.split('/'))
  if (platform === 'win32') {
    mkdirSync(dirname(extracted), { recursive: true })
    writeFileSync(extracted, readZipEntry(archivePath, member))
    return extracted
  }
  await execFileAsync('tar', ['-xzf', basename(archivePath), '-C', workDir, member], { cwd: dirname(archivePath) })
  if (!existsSync(extracted)) throw new Error(`归档里没有 ${member}`)
  return extracted
}

/** 运行 `<binary> --version`,得到 "v26.13.1"。 */
export function probeNodeVersion(binary) {
  const stdout = execFileSync(binary, ['--version'], {
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  })
  return stdout.trim()
}

/** 用给定的 Node 离线拉起 dsh --version,返回 dsh 报告的版本;拉不起来就抛错。 */
export function bootsDsh(nodeBinary, dshEntry) {
  const stdout = execFileSync(nodeBinary, [dshEntry, '--version'], {
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  })
  return stdout.trim()
}

function safeProbe(probe, binary) {
  try {
    return probe(binary)
  } catch {
    return ''
  }
}

async function ensureArchive({ version, platform, arch, cacheDir, mirror, download }) {
  const fileName = nodeArchiveName(version, platform, arch)
  const urls = nodeDownloadUrls(version, platform, arch, mirror)
  const dir = join(cacheDir, fileName.replace(/\.(?:zip|tar\.gz)$/, ''))
  mkdirSync(dir, { recursive: true })
  const archivePath = join(dir, fileName)
  const shasumsPath = join(dir, 'SHASUMS256.txt')
  const cachedCopyMatches = async () => {
    if (!existsSync(archivePath) || !existsSync(shasumsPath)) return false
    try {
      const expected = expectedSha256(readFileSync(shasumsPath, 'utf8'), fileName)
      return (await sha256File(archivePath)) === expected
    } catch {
      return false
    }
  }
  if (await cachedCopyMatches()) return archivePath
  rmSync(archivePath, { force: true })
  await download(urls.shasums, shasumsPath)
  try {
    await download(urls.archive, archivePath)
  } catch (error) {
    rmSync(`${archivePath}.part`, { force: true })
    throw error
  }
  const expected = expectedSha256(readFileSync(shasumsPath, 'utf8'), fileName)
  const actual = await sha256File(archivePath)
  if (actual !== expected) {
    // 坏归档不能留在缓存里冒充「已校验」
    rmSync(archivePath, { force: true })
    throw new Error(
      `${fileName} 的 SHA-256 不匹配(期望 ${expected.slice(0, 12)}…,实际 ${actual.slice(0, 12)}…),来源 ${urls.archive}`,
    )
  }
  return archivePath
}

/**
 * 保证 destDir 里有钉住版本的 Node 可执行文件。
 * - 已暂存且 `--version` 等于钉点 → 不动;
 * - 打包机当前运行的 Node 就是钉点 → 复制(CI);
 * - 否则下载钉点版本并校验 → 解出可执行文件;
 * - 落位前再跑一次 `--version` 确认,替换失败(被占用)时说明原因。
 * 文件操作与网络都从参数进,便于离线测。
 */
export async function stageNodeRuntime({
  version = DSH_NODE_VERSION,
  platform = process.platform,
  arch = process.arch,
  destDir,
  cacheDir,
  runningNode = { path: process.execPath, version: process.version },
  mirror,
  download = downloadToFile,
  extract = extractNodeBinary,
  probe = probeNodeVersion,
  log = console.log,
}) {
  const wanted = `v${version}`
  const archive = nodeArchiveName(version, platform, arch) // 不支持的平台在这里就失败,不触网
  const binary = join(destDir, platform === 'win32' ? 'node.exe' : 'node')
  if (existsSync(binary) && safeProbe(probe, binary) === wanted) {
    return { version, source: 'staged', binary }
  }
  mkdirSync(destDir, { recursive: true })
  const staging = `${binary}.staging`
  rmSync(staging, { force: true })
  let source
  if (runningNode.path && runningNode.version === wanted && existsSync(runningNode.path)) {
    copyFileSync(runningNode.path, staging)
    source = 'running-node'
  } else {
    const archivePath = await ensureArchive({ version, platform, arch, cacheDir, mirror, download })
    const extracted = await extract({
      archivePath,
      version,
      platform,
      arch,
      workDir: join(cacheDir, 'extract'),
    })
    copyFileSync(extracted, staging)
    source = 'download'
  }
  const reported = probe(staging)
  if (reported !== wanted) {
    rmSync(staging, { force: true })
    throw new Error(`暂存的 Node 报告 ${reported || '(无输出)'},应为 ${wanted}`)
  }
  try {
    rmSync(binary, { force: true })
    renameSync(staging, binary)
  } catch (error) {
    rmSync(staging, { force: true })
    throw new Error(
      `无法替换 ${binary}(${error.code ?? error.message}):它可能正被运行中的应用 / dsh 占用,关掉后重试`,
    )
  }
  log(
    `[node-runtime] 随包 Node ${wanted}(${source === 'download' ? `下载 ${archive} 并按 SHA-256 校验` : '复制当前运行的 Node'}) → ${binary}`,
  )
  return { version, source, binary }
}
