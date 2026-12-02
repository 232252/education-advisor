// =============================================================
// WebUI 选文件 — 浏览器 input + POST /upload,不走主机 openDialog
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const openDialog = vi.fn()
const saveDialog = vi.fn()

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ sys: { openDialog, saveDialog } }),
}))

import { acceptFromFilters, pickFile, pickFiles, saveAs } from '../../../src/renderer/lib/dialog'
import { setWebUiRuntime } from '../../../src/renderer/lib/runtime-env'

function mockFileInput(files: File[]) {
  const realCreate = document.createElement.bind(document)
  return vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const el = realCreate(tag)
    if (tag === 'input') {
      Object.defineProperty(el, 'click', {
        configurable: true,
        value: () => {
          Object.defineProperty(el, 'files', { configurable: true, value: files })
          el.dispatchEvent(new Event(files.length > 0 ? 'change' : 'cancel'))
        },
      })
    }
    return el
  })
}

beforeEach(() => {
  setWebUiRuntime(false)
  openDialog.mockReset()
  saveDialog.mockReset()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  setWebUiRuntime(false)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('acceptFromFilters', () => {
  it('扩展名转成 input accept;含 * 则不限制', () => {
    expect(acceptFromFilters([{ name: 'Excel', extensions: ['xlsx', 'xls'] }])).toBe('.xlsx,.xls')
    expect(acceptFromFilters([{ name: 'all', extensions: ['*'] }])).toBe('')
    expect(acceptFromFilters()).toBe('')
  })
})

describe('pickFiles 桌面', () => {
  it('走 sys.openDialog', async () => {
    openDialog.mockResolvedValue({ canceled: false, filePaths: ['/tmp/a.txt'] })
    await expect(pickFiles({ filters: [] })).resolves.toEqual(['/tmp/a.txt'])
    expect(openDialog).toHaveBeenCalled()
  })
})

describe('pickFiles / pickFile WebUI', () => {
  it('用本机文件框并 POST /upload,不弹主机对话框', async () => {
    setWebUiRuntime(true)
    sessionStorage.setItem('ea-webui-k', 'tok-1')
    const file = new File(['hi'], 'notes.txt', { type: 'text/plain' })
    mockFileInput([file])
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, fileId: 'f_opaque_1234567890' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const paths = await pickFiles({
      filters: [{ name: 'text', extensions: ['txt', 'md'] }],
    })
    expect(paths).toEqual(['f_opaque_1234567890'])
    expect(openDialog).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/upload')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(file)
    expect((init.headers as Record<string, string>)['X-EA-Token']).toBe('tok-1')
    expect((init.headers as Record<string, string>)['X-Filename']).toBe(encodeURIComponent('notes.txt'))
  })

  it('旧网关回传主机绝对路径时拒绝，不把路径交给 renderer 业务', async () => {
    setWebUiRuntime(true)
    mockFileInput([new File(['hi'], 'notes.txt')])
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, path: 'C:\\data\\webui-uploads\\notes.txt' }),
      }),
    )
    await expect(pickFile({})).rejects.toThrow('opaque fileId')
  })

  it('saveAs WebUI 创建 pending ticket，后台 HEAD 就绪后触发下载且不弹主机对话框', async () => {
    setWebUiRuntime(true)
    const download = {
      ticket: 'ticket-1',
      url: '/download?ticket=ticket-1',
      filename: 'ranking.csv',
      mimeType: 'text/csv',
      expiresAt: Date.now() + 60_000,
    }
    saveDialog.mockResolvedValue({ canceled: false, filePath: 'download:ticket-1', download })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const fetchMock = vi.fn().mockResolvedValue({ status: 200 })
    vi.stubGlobal('fetch', fetchMock)

    await expect(saveAs({ defaultPath: 'ranking.csv' })).resolves.toBe('download:ticket-1')
    await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect(saveDialog).toHaveBeenCalledWith({ defaultPath: 'ranking.csv' })
    expect(openDialog).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith('/download?ticket=ticket-1', expect.objectContaining({ method: 'HEAD' }))
  })

  it('远程模式上传带 /app/<deviceId> 前缀', async () => {
    window.history.replaceState(null, '', '/app/device-1/#/settings')
    setWebUiRuntime(true)
    mockFileInput([new File(['hi'], 'notes.txt')])
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, fileId: 'f_remote' }) })
    vi.stubGlobal('fetch', fetchMock)
    await expect(pickFile({})).resolves.toBe('f_remote')
    expect(fetchMock.mock.calls[0][0]).toBe('/app/device-1/upload')
  })

  it('远程模式下载 HEAD 与点击均带 remote base', async () => {
    window.history.replaceState(null, '', '/app/device-1/#/settings')
    setWebUiRuntime(true)
    saveDialog.mockResolvedValue({
      canceled: false,
      filePath: 'download:ticket-remote',
      download: { ticket: 'ticket-remote', url: '/downloads/file_1', filename: 'a.csv', mimeType: 'text/csv', expiresAt: Date.now() + 60_000 },
    })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const fetchMock = vi.fn().mockResolvedValue({ status: 200 })
    vi.stubGlobal('fetch', fetchMock)
    await saveAs({ defaultPath: 'a.csv' })
    await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][0]).toBe('/app/device-1/downloads/file_1')
  })

  it('取消选择 → 空数组 / null,不上传', async () => {
    setWebUiRuntime(true)
    mockFileInput([])
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(pickFiles({})).resolves.toEqual([])
    await expect(pickFile({})).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(openDialog).not.toHaveBeenCalled()
  })

  // batch249:网关同时在收的上传有上限,满了回 503。原实现一律当失败抛出 —— 两台设备
  // 同时传文件就有一台报「too many concurrent uploads」,而其实等一下再发就好(File 可以原样重发)。
  it('网关忙(503)时稍后重试,文件原样重发;成功后返回路径', async () => {
    setWebUiRuntime(true)
    const file = new File(['hi'], 'notes.txt', { type: 'text/plain' })
    mockFileInput([file])
    const busy = { ok: false, status: 503, body: null, text: async () => 'too many concurrent uploads' }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(busy)
      .mockResolvedValueOnce(busy)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, fileId: 'f_opaque_1234567890' }),
      })
    vi.stubGlobal('fetch', fetchMock)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const pending = pickFiles({})
    await vi.runAllTimersAsync()
    await expect(pending).resolves.toEqual(['f_opaque_1234567890'])
    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const call of fetchMock.mock.calls) {
      expect((call as [string, RequestInit])[1].body).toBe(file)
    }
  })

  it('网关一直忙:重试到头后如实报错,不无限等', async () => {
    setWebUiRuntime(true)
    mockFileInput([new File(['hi'], 'notes.txt')])
    const busy = { ok: false, status: 503, body: null, text: async () => 'too many concurrent uploads' }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(busy),
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const pending = pickFiles({})
    const outcome = pending.then(
      () => 'resolved',
      (err: unknown) => err,
    )
    await vi.runAllTimersAsync()
    const err = await outcome
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('too many concurrent uploads')
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('文件超限(413)给出看得懂的提示,不是英文状态文本', async () => {
    setWebUiRuntime(true)
    mockFileInput([new File(['hi'], 'big.pdf')])
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 413,
        body: null,
        text: async () => 'file too large (max 209715200 bytes)',
      }),
    )

    await expect(pickFiles({})).rejects.toThrow(/200\s*MB/)
  })

  it('其他失败照旧带出服务端文本', async () => {
    setWebUiRuntime(true)
    mockFileInput([new File([''], 'x.bin')])
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 400, body: null, text: async () => 'empty body' }),
    )
    await expect(pickFiles({})).rejects.toThrow('empty body')
  })
})
