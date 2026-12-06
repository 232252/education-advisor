// =============================================================
// batch 279 — 远程面静态资源:带哈希的可以长期缓存,文本类按手机声明的编码压缩
//
// 缺陷形态:远程面(手机经中继打开)的每个响应都是 no-store、不压缩。手机每打开一次应用,
// 带哈希的静态资源(字体、脚本、样式)整个重下一遍——实测一次页面加载 92 个请求、1.73 MB,
// 第二次打开一个字节都省不下。带哈希的资源内容变了文件名就变,本来可以让浏览器长期缓存。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { randomBytes } from 'node:crypto'
import { brotliDecompress, gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () =>
  (
    await import('./helpers/electron-mock')
  ).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import {
  type GatewayHandle,
  startWebUiGateway,
} from '../../src/main/services/webui/gateway'
import {
  COMPRESS_MIN_BYTES,
  IMMUTABLE_CACHE_CONTROL,
  isHashedAssetPath,
  pickContentEncoding,
  staticAssetCache,
} from '../../src/main/services/webui/static-assets'
import { remoteWebSecurityHeaders } from '../../src/main/services/webui/security'

const brDecompress = promisify(brotliDecompress)
const unzip = promisify(gunzip)

const tmpDir = path.join(fileTmpDir(), `webui-gw-static-${Date.now()}`)
const repeated = (line: string, times: number): string => `${line}\n`.repeat(times)

const FILES: Record<string, string | Buffer> = {
  'index.html': repeated('<div class="row">教学设备</div>', 80),
  'assets/app-Ab12Cd34.js': repeated("console.log('教学助手');", 200),
  'assets/style-Ab12Cd34.css': repeated('.row { color: #333; margin: 0; }', 120),
  'assets/locale.json': repeated('{"label":"成绩"}', 120),
  'assets/tiny-Ab12Cd34.js': 'export const tiny = 1;\n',
  'assets/font-Ab12Cd34.woff2': randomBytes(2048),
  // 真随机字节:压不小,用来验证「压了反而更大就原样发」
  'assets/random-Ab12Cd34.js': randomBytes(4096),
}

let remote: GatewayHandle | null = null
let lan: GatewayHandle | null = null

beforeAll(async () => {
  await fsp.mkdir(path.join(tmpDir, 'assets'), { recursive: true })
  for (const [name, body] of Object.entries(FILES)) {
    await fsp.writeFile(path.join(tmpDir, name), body)
  }
  const base = {
    port: 0,
    token: 'secret-token',
    protocol: 'http' as const,
    bind: 'loopback' as const,
    ipv6: false,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
  }
  // 远程面:远程访问服务启动网关时就是这个形状(固定 remote-web,带远程 CSP)。
  remote = await startWebUiGateway({
    ...base,
    surface: 'remote-web',
    extraSecurityHeaders: remoteWebSecurityHeaders(),
  })
  // 局域网面:没有 surface,行为必须与以前一样。
  lan = await startWebUiGateway(base)
})

beforeEach(() => {
  staticAssetCache.clear()
})

afterAll(async () => {
  await remote?.close()
  await lan?.close()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  /** 原样的头列表(名字, 值 交替):用来数同一个头出现了几次 */
  rawHeaders: string[]
  body: Buffer
}

function get(
  gateway: GatewayHandle | null,
  urlPath: string,
  headers: Record<string, string> = {},
  method = 'GET',
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: gateway?.port, path: `${urlPath}?k=secret-token`, method, headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            rawHeaders: res.rawHeaders,
            body: Buffer.concat(chunks),
          }),
        )
        res.on('error', reject)
      },
    )
    request.on('error', reject)
    request.end()
  })
}

/** 响应里某个头出现的次数 */
const headerCount = (reply: Reply, name: string): number =>
  reply.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === name).length

describe('远程面:带哈希的静态资源可以长期缓存', () => {
  it('带哈希的脚本 / 字体:Cache-Control 是「只进浏览器缓存、一年、不变」,且只出现一份', async () => {
    for (const name of ['app-Ab12Cd34.js', 'font-Ab12Cd34.woff2']) {
      const reply = await get(remote, `/assets/${name}`)
      expect(reply.status).toBe(200)
      // 两份并列时浏览器按更严的那份执行,「可以长期缓存」就白给了
      expect(headerCount(reply, 'cache-control')).toBe(1)
      expect(reply.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL)
    }
  })

  it('应用文档、没带哈希的文件、单页应用的回退:照旧 no-store', async () => {
    for (const urlPath of ['/', '/index.html', '/assets/locale.json', '/students/abc', '/assets/missing-Ab12Cd34.js']) {
      const reply = await get(remote, urlPath)
      expect(reply.status).toBe(200)
      expect(reply.headers['cache-control']).toBe('no-store')
    }
  })

  it('安全头一个不少(缓存策略只动 Cache-Control)', async () => {
    const reply = await get(remote, '/assets/app-Ab12Cd34.js')
    expect(reply.headers['x-content-type-options']).toBe('nosniff')
    expect(reply.headers['x-frame-options']).toBe('DENY')
    expect(reply.headers['referrer-policy']).toBe('no-referrer')
    expect(reply.headers['content-security-policy']).toContain("default-src 'self'")
  })

  it('HEAD 只回头部', async () => {
    const reply = await get(remote, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'br' }, 'HEAD')
    expect(reply.status).toBe(200)
    expect(reply.headers['cache-control']).toBe(IMMUTABLE_CACHE_CONTROL)
    expect(Number(reply.headers['content-length'])).toBeGreaterThan(0)
    expect(reply.body).toHaveLength(0)
  })
})

describe('远程面:文本类资源按手机声明的编码压缩', () => {
  it('手机要 brotli 就发 brotli:正文解开后与磁盘文件逐字节一致,长度是压缩后的', async () => {
    const reply = await get(remote, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'gzip, deflate, br, zstd' })
    expect(reply.headers['content-encoding']).toBe('br')
    expect(reply.headers['vary']).toBe('Accept-Encoding')
    expect(reply.headers['content-type']).toBe('text/javascript; charset=utf-8')
    expect(Number(reply.headers['content-length'])).toBe(reply.body.length)
    expect(reply.body.length).toBeLessThan(Buffer.byteLength(String(FILES['assets/app-Ab12Cd34.js'])) / 3)
    expect(Buffer.from(await brDecompress(reply.body)).toString('utf8')).toBe(FILES['assets/app-Ab12Cd34.js'])
  })

  it('手机只要 gzip 就发 gzip;不声明就原样发', async () => {
    const gz = await get(remote, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'gzip' })
    expect(gz.headers['content-encoding']).toBe('gzip')
    expect(Buffer.from(await unzip(gz.body)).toString('utf8')).toBe(FILES['assets/app-Ab12Cd34.js'])

    const plain = await get(remote, '/assets/app-Ab12Cd34.js')
    expect(plain.headers['content-encoding']).toBeUndefined()
    expect(plain.body.toString('utf8')).toBe(FILES['assets/app-Ab12Cd34.js'])
    // 内容没变,压缩与否都跟着手机的要求走:必须带 Vary,免得缓存串用
    expect(plain.headers.vary).toBe('Accept-Encoding')
  })

  it('手机明确不要 brotli 时退到 gzip;别的写法一律不压缩', async () => {
    const fallback = await get(remote, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'br;q=0, gzip;q=1' })
    expect(fallback.headers['content-encoding']).toBe('gzip')
    const weird = await get(remote, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'compress, identity'})
    expect(weird.headers['content-encoding']).toBeUndefined()
    expect(weird.body.toString('utf8')).toBe(FILES['assets/app-Ab12Cd34.js'])
  })

  it('字体这类本来就压缩过的、以及不满 1 KiB 的:不压缩(压了只会更大或白费)', async () => {
    const font = await get(remote, '/assets/font-Ab12Cd34.woff2', { 'accept-encoding': 'br, gzip' })
    expect(font.headers['content-encoding']).toBeUndefined()
    expect(font.headers.vary).toBeUndefined()
    expect(font.body.equals(FILES['assets/font-Ab12Cd34.woff2'] as Buffer)).toBe(true)

    const tiny = await get(remote, '/assets/tiny-Ab12Cd34.js', { 'accept-encoding': 'br, gzip' })
    expect(tiny.headers['content-encoding']).toBeUndefined()
    expect(tiny.headers.vary).toBeUndefined()
    expect(tiny.body.toString('utf8')).toBe(FILES['assets/tiny-Ab12Cd34.js'])
  })

  it('压了反而更大的「随机」内容:原样发(仍带 Vary,这类文件的应答取决于手机要什么编码)', async () => {
    const reply = await get(remote, '/assets/random-Ab12Cd34.js', { 'accept-encoding': 'br, gzip' })
    expect(reply.headers['content-encoding']).toBeUndefined()
    expect(reply.headers.vary).toBe('Accept-Encoding')
    expect(reply.body.equals(FILES['assets/random-Ab12Cd34.js'] as Buffer)).toBe(true)
  })

  it('应用文档与没带哈希的 JSON 也压缩,但不缓存', async () => {
    const document = await get(remote, '/', { 'accept-encoding': 'br' })
    expect(document.headers['content-encoding']).toBe('br')
    expect(document.headers['cache-control']).toBe('no-store')
    expect(Buffer.from(await brDecompress(document.body)).toString('utf8')).toBe(FILES['index.html'])

    const json = await get(remote, '/assets/locale.json', { 'accept-encoding': 'gzip' })
    expect(json.headers['content-encoding']).toBe('gzip')
    expect(json.headers['cache-control']).toBe('no-store')
    expect(Buffer.from(await unzip(json.body)).toString('utf8')).toBe(FILES['assets/locale.json'])
  })

  it('压缩结果留在内存里:同一个文件取两次只压一次', async () => {
    const before = staticAssetCache.stats()
    await get(remote, '/assets/style-Ab12Cd34.css', { 'accept-encoding': 'br' })
    await get(remote, '/assets/style-Ab12Cd34.css', { 'accept-encoding': 'br' })
    await get(remote, '/assets/style-Ab12Cd34.css', { 'accept-encoding': 'gzip' })
    const after = staticAssetCache.stats()
    expect(after.brotli - before.brotli).toBe(1)
    expect(after.gzip - before.gzip).toBe(1)
    expect(after.hits - before.hits).toBe(1)
  })

  it('文件在磁盘上变了(版本更新):发新内容,不发旧的那份', async () => {
    const original = FILES['assets/app-Ab12Cd34.js'] as string
    const first = await get(remote, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'gzip' })
    expect(Buffer.from(await unzip(first.body)).toString('utf8')).toBe(original)
    const changed = repeated('export const newer = true;', 300)
    await fsp.writeFile(path.join(tmpDir, 'assets/app-Ab12Cd34.js'), changed)
    try {
      const second = await get(remote, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'gzip' })
      expect(Buffer.from(await unzip(second.body)).toString('utf8')).toBe(changed)
    } finally {
      await fsp.writeFile(path.join(tmpDir, 'assets/app-Ab12Cd34.js'), original)
    }
  })
})

describe('局域网面:行为不变', () => {
  it('不缓存、不压缩,正文照旧', async () => {
    const reply = await get(lan, '/assets/app-Ab12Cd34.js', { 'accept-encoding': 'br, gzip' })
    expect(reply.status).toBe(200)
    expect(reply.headers['cache-control']).toBe('no-store')
    expect(reply.headers['content-encoding']).toBeUndefined()
    expect(reply.headers.vary).toBeUndefined()
    expect(reply.body.toString('utf8')).toBe(FILES['assets/app-Ab12Cd34.js'])
  })
})

describe('纯函数', () => {
  it('带哈希的路径:vite 的产物形状 /assets/<名字>-<至少 8 位哈希>.<扩展名>', () => {
    for (const yes of ['/assets/index-MX0IUb8B.css', '/assets/zh-_Qz9HlAY.js', '/assets/inter-latin-wght-normal-Dx4kXJAl.woff2']) {
      expect(isHashedAssetPath(yes)).toBe(true)
    }
    for (const no of ['/', '/index.html', '/assets/app.js', '/assets/app-abc.js', '/assets/app-abcd.js', '/assets/app-abc12345.js/', '/im/assets/app-abc12345.js', '/app-abc12345.js']) {
      expect(isHashedAssetPath(no)).toBe(false)
    }
  })

  it('编码协商:优先 brotli,其次 gzip;q=0 的不算', () => {
    expect(pickContentEncoding('gzip, deflate, br, zstd')).toBe('br')
    expect(pickContentEncoding('gzip')).toBe('gzip')
    expect(pickContentEncoding('br;q=0, gzip;q=0.5')).toBe('gzip')
    // 质量值低的让路:按 RFC 9110 取权重高的,平局取更小的 brotli
    expect(pickContentEncoding('br;q=0.5, gzip;q=1.0')).toBe('gzip')
    expect(pickContentEncoding('br;q=1.0, gzip;q=1.0')).toBe('br')
    expect(pickContentEncoding('*')).toBe('gzip')
    expect(pickContentEncoding('identity')).toBe('')
    expect(pickContentEncoding('*;q=0')).toBe('')
    expect(pickContentEncoding(undefined)).toBe('')
    expect(pickContentEncoding('')).toBe('')
  })

  it('压缩门槛 1 KiB', () => {
    expect(COMPRESS_MIN_BYTES).toBe(1024)
  })
})
