// =============================================================
// WebUI 选文件 — 浏览器 input + POST /upload,不走主机 openDialog
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const openDialog = vi.fn()
const saveDialog = vi.fn()

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ sys: { openDialog, saveDialog } }),
}))

import {
  acceptFromFilters,
  pickFile,
  pickFileRefs,
  pickFiles,
  pickFolder,
  saveAs,
  uploadBrowserFiles,
} from '../../../src/renderer/lib/dialog'
import { setWebUiCapabilities, setWebUiRuntime } from '../../../src/renderer/lib/runtime-env'

function mockFileInput(files: File[]) {
  const realCreate = document.createElement.bind(document)
  // 重载签名 createElement<K> 收窄不了: 这里只拦 input, 整体按原函数类型断言
  const create = (tag: string) => {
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
  }
  return vi.spyOn(document, 'createElement').mockImplementation(create as typeof document.createElement)
}

beforeEach(() => {
  setWebUiRuntime(false)
  setWebUiCapabilities([])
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

describe('pickFolder — 选文件夹(一键全包给整个文件夹的作业)', () => {
  it('桌面: openDialog 带 openDirectory,返回所选文件夹', async () => {
    openDialog.mockResolvedValue({ canceled: false, filePaths: ['D:/作业/九班'] })
    await expect(pickFolder({ title: '选作业文件夹' })).resolves.toBe('D:/作业/九班')
    expect(openDialog).toHaveBeenCalledWith({
      title: '选作业文件夹',
      properties: ['openDirectory'],
    })
  })

  it('桌面: 取消或没选返回 null', async () => {
    openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    await expect(pickFolder()).resolves.toBeNull()
    openDialog.mockResolvedValue(undefined)
    await expect(pickFolder()).resolves.toBeNull()
  })

  it('WebUI(手机)上没有选文件夹这回事: 不弹主机对话框,直接 null', async () => {
    setWebUiRuntime(true)
    await expect(pickFolder()).resolves.toBeNull()
    expect(openDialog).not.toHaveBeenCalled()
  })

  it('桌面主窗口也走 Web 桥,但它持有 native-device 能力: 照样弹系统的选文件夹框', async () => {
    setWebUiRuntime(true)
    setWebUiCapabilities(['native-device'])
    openDialog.mockResolvedValue({ canceled: false, filePaths: ['D:/作业/九班'] })
    await expect(pickFolder({ title: '选作业文件夹' })).resolves.toBe('D:/作业/九班')
    expect(openDialog).toHaveBeenCalledWith({
      title: '选作业文件夹',
      properties: ['openDirectory'],
    })
    // 别的能力位不算数: 只有 native-device 才是「这台机器本身」
    setWebUiCapabilities(['host-admin'])
    await expect(pickFolder()).resolves.toBeNull()
    expect(openDialog).toHaveBeenCalledTimes(1)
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

// 主线回归(#69 起桌面主窗口也走 Web 桥): pickFiles 在网页版上返回的是上传得到的不透明 fileId,
// 不是主机路径 —— 批改页把它当路径交给主进程, 整条「导入试卷 / 从样卷识别」被主进程拒掉
// (「Web 上传文件必须提供非空 fileId」)。要交给主进程的文件一律走 pickFileRefs。
describe('pickFileRefs — 要交给主进程的文件引用(桌面给路径, 网页版给上传的 fileId, 都带原文件名)', () => {
  it('桌面: 系统对话框多选, 每个文件给 { name: 文件名, path }', async () => {
    openDialog.mockResolvedValue({
      canceled: false,
      filePaths: ['D:/作业/张三_1.jpg', 'C:\\扫描件\\李四.jpg'],
    })
    await expect(pickFileRefs({ filters: [] })).resolves.toEqual([
      { name: '张三_1.jpg', path: 'D:/作业/张三_1.jpg' },
      { name: '李四.jpg', path: 'C:\\扫描件\\李四.jpg' },
    ])
    expect(openDialog).toHaveBeenCalledWith({ filters: [], properties: ['openFile', 'multiSelections'] })
  })

  it('桌面: 取消或没选返回 []', async () => {
    openDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    await expect(pickFileRefs({})).resolves.toEqual([])
    openDialog.mockResolvedValue(undefined)
    await expect(pickFileRefs({})).resolves.toEqual([])
  })

  it('网页版(手机与桌面主窗口): 逐个上传, 每个文件给 { name: 原文件名, fileId }, 不带 path', async () => {
    setWebUiRuntime(true)
    mockFileInput([new File(['a'], '张三_1.jpg'), new File(['b'], '张三_2.jpg')])
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, fileId: 'f_opaque_1111111111' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, fileId: 'f_opaque_2222222222' }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const refs = await pickFileRefs({})
    expect(refs).toEqual([
      { name: '张三_1.jpg', fileId: 'f_opaque_1111111111' },
      { name: '张三_2.jpg', fileId: 'f_opaque_2222222222' },
    ])
    for (const ref of refs) expect(ref).not.toHaveProperty('path')
    // 原文件名来自文件框选的那个文件, 按选择顺序各传一次
    expect(fetchMock.mock.calls.map((call) => (call as [string, RequestInit])[1].body)).toEqual([
      expect.any(File),
      expect.any(File),
    ])
    expect(openDialog).not.toHaveBeenCalled()
  })

  it('网页版: 取消返回 [], 不上传', async () => {
    setWebUiRuntime(true)
    mockFileInput([])
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(pickFileRefs({})).resolves.toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('uploadBrowserFiles — 拖进来 / 粘贴进来的文件走同一条上传通道(ADR 0023)', () => {
  const ok = (fileId: string) => ({ ok: true, status: 200, json: async () => ({ success: true, fileId }) })

  it('逐个 POST /upload, 返回与 pickFileRefs 同形的 { name, fileId };显示名可以另起', async () => {
    setWebUiRuntime(true)
    const a = new File(['a'], '作业1.jpg', { type: 'image/jpeg' })
    const b = new File(['b'], 'image.png', { type: 'image/png' })
    const fetchMock = vi.fn().mockResolvedValueOnce(ok('f_drop_1111111111')).mockResolvedValueOnce(ok('f_drop_2222222222'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      uploadBrowserFiles([{ file: a, name: '作业1.jpg' }, { file: b, name: '粘贴图片-2.png' }]),
    ).resolves.toEqual([
      { name: '作业1.jpg', fileId: 'f_drop_1111111111' },
      { name: '粘贴图片-2.png', fileId: 'f_drop_2222222222' },
    ])
    const [, first] = fetchMock.mock.calls[0] as [string, RequestInit]
    const [, second] = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(first.body).toBe(a)
    expect(second.body).toBe(b)
    // 上传时带的原文件名就是显示名: 主进程与提示里看到的都是它
    expect((second.headers as Record<string, string>)['X-Filename']).toBe(
      encodeURIComponent('粘贴图片-2.png'),
    )
  })

  it('没有文件就不发请求', async () => {
    setWebUiRuntime(true)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(uploadBrowserFiles([])).resolves.toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('其中一个传不上去: 整批报错, 不留下半截', async () => {
    setWebUiRuntime(true)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok('f_drop_1111111111'))
      .mockResolvedValueOnce({ ok: false, status: 413, text: async () => 'max 209715200 bytes' })
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      uploadBrowserFiles([
        { file: new File(['a'], 'a.jpg'), name: 'a.jpg' },
        { file: new File(['b'], 'b.jpg'), name: 'b.jpg' },
      ]),
    ).rejects.toThrow('200 MB')
  })

  it('不走桥的运行没有这条上传通道: 明确拒绝, 不假装成功', async () => {
    setWebUiRuntime(false)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      uploadBrowserFiles([{ file: new File(['a'], 'a.jpg'), name: 'a.jpg' }]),
    ).rejects.toThrow('不支持')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
