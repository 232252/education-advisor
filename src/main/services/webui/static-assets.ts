// =============================================================
// static-assets — 远程面静态资源的投递策略:浏览器缓存 + 压缩
//
// 远程面的页面要经「电脑 → 中继 → Cloudflare → 手机」取回。以前每个响应都是 no-store、
// 不压缩:手机每打开一次应用,带哈希的静态资源(字体、脚本、样式,近 10 MB)整个重下一遍
// (实测一次页面加载 92 个请求、1.73 MB,第二次打开一个字节都省不下)。
// - 带内容哈希的资源(/assets/<名字>-<哈希>.<扩展名>)内容变了文件名就变,可以让浏览器长期缓存。
//   只进浏览器缓存(private):路径里带设备号,应用文档与接口必须每次经中继鉴权,不能让
//   Cloudflare / Nginx 这类共享缓存存下来。
// - 文本类资源(js / css / json / html / svg)按手机声明的 Accept-Encoding 压缩一次,结果留在内存里。
//   省的是电脑上行与中继这一段;Cloudflare 那一段它自己会压。
// 其余响应(应用文档、接口、上传下载)照旧 no-store。局域网面与开发代理不走这里。
// =============================================================

import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib'

/** 带哈希的静态资源的缓存头:只进浏览器缓存、一年、期间不重新验证。 */
export const IMMUTABLE_CACHE_CONTROL = 'private, max-age=31536000, immutable'
/** 小于这个数就不压:压不出多少,还要多两三个头。 */
export const COMPRESS_MIN_BYTES = 1024

// vite 的产物形状:/assets/<名字>-<至少 8 位哈希>.<扩展名>。只认这一种:没有哈希的文件
// (应用文档、手写的 json)内容会原地变,缓存了就会发旧的。
const HASHED_ASSET_PATH = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/

/** 是不是带内容哈希的静态资源。 */
export function isHashedAssetPath(pathname: string): boolean {
  return HASHED_ASSET_PATH.test(pathname)
}

const COMPRESSIBLE = new Set([
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.html',
  '.htm',
  '.svg',
  '.map',
  '.txt',
  '.webmanifest',
])

/** 按扩展名判断要不要压缩。字体、图片、音视频本来就压缩过,再压只会更大。 */
export function compressibleAssetType(pathname: string): boolean {
  const dot = pathname.lastIndexOf('.')
  return dot > pathname.lastIndexOf('/') && COMPRESSIBLE.has(pathname.slice(dot).toLowerCase())
}

export type ContentEncoding = 'br' | 'gzip'

/**
 * 手机声明的 Accept-Encoding 里挑一个:按 RFC 9110 取权重高的,平局取更小的 brotli;
 * 都不收就返回 ''(原样发)。通配只当作接受 gzip(通配保证不了认识 brotli)。
 */
export function pickContentEncoding(acceptEncoding: string | undefined): ContentEncoding | '' {
  if (!acceptEncoding) return ''
  const quality = new Map<string, number>()
  for (const part of acceptEncoding.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';')
    if (!name) continue
    let q = 1
    for (const param of params) {
      const [key, value] = (param ?? '').trim().split('=')
      if (key === 'q') {
        const parsed = Number.parseFloat(value ?? '')
        q = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 1) : 0
      }
    }
    quality.set(name, q)
  }
  const wildcard = quality.get('*') ?? 0
  const br = quality.get('br') ?? 0
  const gzipQ = quality.get('gzip') ?? wildcard
  if (br <= 0 && gzipQ <= 0) return ''
  return br >= gzipQ ? 'br' : 'gzip'
}

export interface CompressedBody {
  body: Buffer
  /** false = 压了反而更大,发的是原文(不能带 Content-Encoding) */
  encoded: boolean
}

interface CacheEntry {
  /** 文件的修改时间与大小:变了就重读、重压(带哈希的文件名下内容不会原地变,这是保险) */
  mtimeMs: number
  size: number
  bodies: Partial<Record<ContentEncoding, Promise<CompressedBody>>>
}

export interface StaticAssetStats {
  /** 实际压缩的次数 */
  brotli: number
  gzip: number
  /** 直接用了内存里那份的次数 */
  hits: number
  entries: number
}

const brotliAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

// brotli 第 6 档:真实产物 3.06 MB → 0.93 MB,全部压完约 150 毫秒(第 9 档只再小 2%,要 3 倍时间)。
const compressors: Record<ContentEncoding, (raw: Buffer) => Promise<Buffer>> = {
  br: (raw) =>
    brotliAsync(raw, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    }),
  gzip: (raw) => gzipAsync(raw, { level: 6 }),
}

/**
 * 压缩结果的内存缓存:同一个文件、同一种编码只压一次。键是文件路径,按修改时间与大小判断有没有变。
 * 同时到达的两个请求共用同一次压缩。条目数有上限,超出丢最久没用的。
 */
export function createStaticAssetCache(maxEntries = 512) {
  const entries = new Map<string, CacheEntry>()
  const counts = { brotli: 0, gzip: 0, hits: 0 }

  async function compress(encoding: ContentEncoding, raw: Buffer): Promise<CompressedBody> {
    const compressed = await compressors[encoding](raw)
    if (encoding === 'br') counts.brotli += 1
    else counts.gzip += 1
    return compressed.length < raw.length
      ? { body: compressed, encoded: true }
      : { body: raw, encoded: false }
  }

  return {
    /** 取某个文件某种编码下的正文(必要时读文件并压缩)。 */
    async body(
      filePath: string,
      encoding: ContentEncoding,
      file: { mtimeMs: number; size: number },
    ): Promise<CompressedBody> {
      let entry = entries.get(filePath)
      if (!entry || entry.mtimeMs !== file.mtimeMs || entry.size !== file.size) {
        entry = { mtimeMs: file.mtimeMs, size: file.size, bodies: {} }
        while (entries.size >= maxEntries) {
          entries.delete(entries.keys().next().value as string)
        }
      } else {
        entries.delete(filePath)
      }
      // 重新插入 = 挪到 Map 的末尾(最久没用的在前面)。
      entries.set(filePath, entry)
      let pending = entry.bodies[encoding]
      if (!pending) {
        pending = readFile(filePath).then((raw) => compress(encoding, raw))
        entry.bodies[encoding] = pending
        // 读失败(文件被换、被占)不留在缓存里:下一次请求重试。
        void pending.catch(() => {
          if (entry.bodies[encoding] === pending) delete entry.bodies[encoding]
        })
      } else {
        counts.hits += 1
      }
      return pending
    },
    clear: (): void => {
      entries.clear()
    },
    stats: (): StaticAssetStats => ({
      brotli: counts.brotli,
      gzip: counts.gzip,
      hits: counts.hits,
      entries: entries.size,
    }),
  }
}

/** 网关共用的那一份:应用运行期间一直在,重新启动网关(换令牌、改设置)不必重压。 */
export const staticAssetCache = createStaticAssetCache()
