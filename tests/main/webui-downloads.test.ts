import fsp from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'
import {
  contentDisposition,
  DownloadService,
  DOWNLOAD_REFERENCE_PREFIX,
  mimeForDownload,
  safeDownloadFilename,
} from '../../src/main/services/webui/downloads'

const root = path.join(fileTmpDir(), `webui-downloads-${Date.now()}`)
const service = new DownloadService({ rootDir: root })
let server: http.Server
let baseUrl = ''

beforeAll(async () => {
  await fsp.mkdir(root, { recursive: true })
  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void service.serve(
      url.searchParams.get('ticket') || '',
      req,
      res,
      typeof req.headers['x-client-id'] === 'string' ? req.headers['x-client-id'] : undefined,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  await fsp.rm(root, { recursive: true, force: true })
})

describe('WebUI controlled downloads', () => {
  it('pending → HEAD 就绪 → GET 一次性下载，响应头安全且清理暂存', async () => {
    const created = await service.create({ filename: '排名.csv', ownerClientId: 'client-a' })
    expect(created.reference.startsWith(DOWNLOAD_REFERENCE_PREFIX)).toBe(true)
    expect(created.download.url).not.toContain(root)
    expect(created.download.mimeType).toContain('text/csv')

    const destination = service.resolveDestination(created.reference, 'client-a')
    expect(path.dirname(destination)).toBe(root)
    expect(() => service.resolveDestination(created.reference, 'client-b')).toThrow('access denied')

    const pending = await fetch(`${baseUrl}${created.download.url}`, { method: 'HEAD' })
    expect(pending.status).toBe(409)
    await fsp.writeFile(destination, 'name,score\nAda,99\n')
    await service.finalize(created.reference, 'client-a')

    const head = await fetch(`${baseUrl}${created.download.url}`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-disposition')).toContain("filename*=UTF-8''")
    expect(head.headers.get('content-disposition')).toContain(encodeURIComponent('排名.csv'))
    expect(head.headers.get('x-content-type-options')).toBe('nosniff')

    const downloaded = await fetch(`${baseUrl}${created.download.url}`)
    expect(downloaded.status).toBe(200)
    expect(await downloaded.text()).toBe('name,score\nAda,99\n')
    expect((await fetch(`${baseUrl}${created.download.url}`)).status).toBe(404)
    await vi.waitFor(async () => {
      await expect(fsp.stat(destination)).rejects.toThrow()
    })
  })

  it('通用 saveAs 场景：handler 只写文件、未 finalize，首次 HEAD/GET 自动就绪', async () => {
    const created = await service.create({ filename: 'report.txt', ownerClientId: 'client-a' })
    await fsp.writeFile(service.resolveDestination(created.reference, 'client-a'), 'ok')
    const head = await fetch(`${baseUrl}${created.download.url}`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await (await fetch(`${baseUrl}${created.download.url}`)).text()).toBe('ok')
  })

  it('敏感 pending ticket 在 finalize 前即使文件存在也不可下载', async () => {
    const created = await service.create({
      filename: 'privacy-backup.json',
      ownerClientId: 'client-a',
      autoReady: false,
    })
    await fsp.writeFile(service.resolveDestination(created.reference, 'client-a'), 'secret')
    expect((await fetch(`${baseUrl}${created.download.url}`, { method: 'HEAD' })).status).toBe(409)
    expect((await fetch(`${baseUrl}${created.download.url}`)).status).toBe(409)

    await service.finalize(created.reference, 'client-a', () => true)
    expect((await fetch(`${baseUrl}${created.download.url}`, { method: 'HEAD' })).status).toBe(200)
    expect(await (await fetch(`${baseUrl}${created.download.url}`)).text()).toBe('secret')
  })

  it('finalize 授权回调失败时保持 pending，不暴露已写文件', async () => {
    const created = await service.create({ filename: 'private.json', ownerClientId: 'client-a' })
    await fsp.writeFile(service.resolveDestination(created.reference, 'client-a'), 'secret')
    service.requireFinalize(created.reference, 'client-a')
    await expect(service.finalize(created.reference, 'client-a', () => false)).rejects.toThrow(
      'authorization changed',
    )
    expect((await fetch(`${baseUrl}${created.download.url}`, { method: 'HEAD' })).status).toBe(409)
    service.cancel(created.reference, 'client-a')
  })

  it('HEAD 的 stat 等待期间切换为仅 finalize 后，不再自动就绪', async () => {
    const created = await service.create({ filename: 'race.json', ownerClientId: 'client-a' })
    const destination = service.resolveDestination(created.reference, 'client-a')
    let releaseStat!: () => void
    let signalStatStarted!: () => void
    const statGate = new Promise<void>((resolve) => { releaseStat = resolve })
    const statStarted = new Promise<void>((resolve) => { signalStatStarted = resolve })
    const statSpy = vi.spyOn(fsp, 'stat').mockImplementationOnce(async () => {
      signalStatStarted()
      await statGate
      return {} as Awaited<ReturnType<typeof fsp.stat>>
    })
    try {
      const head = fetch(`${baseUrl}${created.download.url}`, { method: 'HEAD' })
      await statStarted
      service.requireFinalize(created.reference, 'client-a')
      await fsp.writeFile(destination, 'secret')
      releaseStat()
      expect((await head).status).toBe(409)
      expect((await fetch(`${baseUrl}${created.download.url}`)).status).toBe(409)
    } finally {
      releaseStat()
      statSpy.mockRestore()
      service.cancel(created.reference, 'client-a')
    }
  })

  it('ready ticket 重复 finalize 仍执行授权回调', async () => {
    const created = await service.create({
      filename: 'ready-private.json',
      ownerClientId: 'client-a',
      autoReady: false,
    })
    await fsp.writeFile(service.resolveDestination(created.reference, 'client-a'), 'secret')
    await service.finalize(created.reference, 'client-a', () => true)
    await expect(service.finalize(created.reference, 'client-a', () => false)).rejects.toThrow(
      'authorization changed',
    )
    service.cancel(created.reference, 'client-a')
  })

  it('已有文件 ticket 不删除源文件，并拒绝根外路径', async () => {
    const source = path.join(root, 'source.log')
    await fsp.writeFile(source, 'log')
    const info = await service.createForFile({
      absolutePath: source,
      rootDir: root,
      ownerClientId: 'client-a',
    })
    expect(await (await fetch(`${baseUrl}${info.url}`)).text()).toBe('log')
    expect(await fsp.readFile(source, 'utf-8')).toBe('log')

    const outside = path.join(path.dirname(root), `outside-${Date.now()}.txt`)
    await fsp.writeFile(outside, 'secret')
    await expect(
      service.createForFile({ absolutePath: outside, rootDir: root, ownerClientId: 'client-a' }),
    ).rejects.toThrow('outside')
    await fsp.rm(outside, { force: true })
  })

  it('ready ticket 创建后允许根被替换为根外链接时拒绝 HEAD/GET', async () => {
    const allowedRoot = path.join(root, 'report-root')
    const movedRoot = path.join(root, 'report-root-moved')
    const outside = path.join(path.dirname(root), `swap-secret-${Date.now()}`)
    const source = path.join(allowedRoot, 'report.md')
    await fsp.mkdir(allowedRoot, { recursive: true })
    await fsp.mkdir(outside, { recursive: true })
    await fsp.writeFile(source, 'public')
    await fsp.writeFile(path.join(outside, 'report.md'), 'secret')
    const info = await service.createForFile({
      absolutePath: source,
      rootDir: allowedRoot,
      ownerClientId: 'client-a',
    })
    try {
      await fsp.rename(allowedRoot, movedRoot)
      await fsp.symlink(outside, allowedRoot, process.platform === 'win32' ? 'junction' : 'dir')
      expect((await fetch(`${baseUrl}${info.url}`, { method: 'HEAD' })).status).toBe(404)
      const downloaded = await fetch(`${baseUrl}${info.url}`)
      expect(downloaded.status).toBe(404)
      expect(await downloaded.text()).not.toContain('secret')
    } finally {
      await fsp.rm(allowedRoot, { force: true })
      await fsp.rm(movedRoot, { recursive: true, force: true })
      await fsp.rm(outside, { recursive: true, force: true })
    }
  })

  it('ticket 绑定 owner，跨 client 请求被拒绝', async () => {
    const created = await service.create({ filename: 'private.csv', ownerClientId: 'client-a' })
    await fsp.writeFile(service.resolveDestination(created.reference, 'client-a'), 'secret')
    const denied = await fetch(`${baseUrl}${created.download.url}`, {
      headers: { 'x-client-id': 'client-b' },
    })
    expect(denied.status).toBe(403)
    const allowed = await fetch(`${baseUrl}${created.download.url}`, {
      headers: { 'x-client-id': 'client-a' },
    })
    expect(allowed.status).toBe(200)
    expect(await allowed.text()).toBe('secret')
  })

  it('MIME、文件名清洗与 Content-Disposition 防注入', () => {
    expect(mimeForDownload('a.xlsx')).toContain('spreadsheetml')
    expect(mimeForDownload('a.unknown')).toBe('application/octet-stream')
    expect(safeDownloadFilename('..\\evil\r\n.xlsx')).toBe('_evil.xlsx')
    const header = contentDisposition('a"\r\nb.txt')
    expect(header).not.toContain('\r')
    expect(header).not.toContain('\n')
    expect(header).toContain('filename="a_b.txt"')
  })
})
