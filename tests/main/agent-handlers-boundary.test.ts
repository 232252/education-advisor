// =============================================================
// batch 273 — Agent IPC(ipc/agent-handlers.ts)的边界测试(此前整份没盖)
//
// 这 8 个入口经本机 WebUI 网关同样可达。照出的:patch 的「是对象」判断放行数组
// (`typeof [] === 'object'`)——与 batch271 批改 IPC 的 isRecord 同一个毛病。
// updateAgent 本身的字段校验(空名 / 拼错的档位 / 失败不留半截)在 agent-service-update.test.ts。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as IPC from '@shared/ipc-channels'
import fsp from 'node:fs/promises'
import path from 'node:path'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

const mocks = vi.hoisted(() => ({
  win: {},
  service: {
    listAgents: vi.fn(() => [{ id: 'a1' }]),
    getAgent: vi.fn(async (id: string) => ({ id, name: 'A' })),
    toggleAgent: vi.fn(async () => ({ success: true })),
    updateAgent: vi.fn((): { success: boolean; error?: string } => ({ success: true })),
    setSoul: vi.fn(() => ({ success: true })),
    setRules: vi.fn((): { success: boolean; error?: string } => ({ success: true })),
    runAgent: vi.fn(() => Promise.resolve()),
    abortAgent: vi.fn(async () => true),
  },
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  BrowserWindow: class {},
}))
vi.mock('../../src/main/services/agent-service', () => ({ agentService: mocks.service }))

import { registerAgentHandlers } from '../../src/main/ipc/agent-handlers'
import { newFileId, registerUploadedFile } from '../../src/main/services/webui/file-plane'
import * as uploadRefs from '../../src/main/services/webui/upload-refs'
import { UNAVAILABLE_UPLOAD_NOTE } from '../../src/main/services/webui/upload-refs'
import { tempDirAsync } from './helpers/temp-dir'

async function call(channel: string, ...args: unknown[]) {
  return callWith({} as never, channel, ...args)
}

async function callWith(event: unknown, channel: string, ...args: unknown[]) {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return fn(event as never, ...args)
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

let errorLog: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
  registerAgentHandlers(mocks.win as never)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('agent-handlers IPC 边界', () => {
  it('list: 给 service 的列表;service 抛错时回空数组(界面契约),不把原始异常抛出去', async () => {
    expect(await call(IPC.IPC_AGENT_LIST)).toEqual([{ id: 'a1' }])
    mocks.service.listAgents.mockImplementationOnce(() => {
      throw new Error('agents.yaml 读不出来')
    })
    expect(await call(IPC.IPC_AGENT_LIST)).toEqual([])
    expect(errorLog).toHaveBeenCalled()
  })

  it('get: 委托;抛错时回 null(界面的「不存在」),日志标签带 id', async () => {
    expect(await call(IPC.IPC_AGENT_GET, 'a1')).toEqual({ id: 'a1', name: 'A' })
    mocks.service.getAgent.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    expect(await call(IPC.IPC_AGENT_GET, 'a1')).toBeNull()
    expect(errorLog.mock.calls.some((c: unknown[]) => String(c[0]).includes('agent:get failed for "a1"'))).toBe(
      true,
    )
  })

  it('toggle: 委托并带回结果;抛错回失败信封', async () => {
    expect(await call(IPC.IPC_AGENT_TOGGLE, 'a1', false)).toEqual({ success: true })
    expect(mocks.service.toggleAgent).toHaveBeenCalledWith('a1', false)
    mocks.service.toggleAgent.mockImplementationOnce(() => {
      throw new Error('nope')
    })
    expect(await call(IPC.IPC_AGENT_TOGGLE, 'a1', true)).toEqual({ success: false, error: 'nope' })
  })

  it('update: id 空 / 非字符串、patch 非对象 / 数组 → 失败,不碰 service', async () => {
    const bad = (await call(IPC.IPC_AGENT_UPDATE, '', { name: 'x' })) as { success: boolean }
    expect(bad.success).toBe(false)
    expect((await call(IPC.IPC_AGENT_UPDATE, 7, { name: 'x' })) as { success: boolean }).toMatchObject({
      success: false,
    })
    for (const patch of [null, 'x', 3, [1]]) {
      const r = (await call(IPC.IPC_AGENT_UPDATE, 'a1', patch)) as { success: boolean }
      expect(r.success, String(JSON.stringify(patch))).toBe(false)
    }
    expect(mocks.service.updateAgent).not.toHaveBeenCalled()
  })

  it('update: 成功时附带最新列表与详情;service 说失败时原样带回', async () => {
    const r = await call(IPC.IPC_AGENT_UPDATE, 'a1', { name: '新名' })
    expect(r).toEqual({
      success: true,
      agents: [{ id: 'a1' }],
      detail: { id: 'a1', name: 'A' },
    })
    expect(mocks.service.updateAgent).toHaveBeenCalledWith('a1', { name: '新名' })

    mocks.service.updateAgent.mockReturnValueOnce({ success: false, error: 'Agent not found' })
    expect(await call(IPC.IPC_AGENT_UPDATE, 'a1', { name: 'x' })).toEqual({
      success: false,
      error: 'Agent not found',
    })
  })

  it('setSoul / setRules: id 或 content 非字符串 → 失败;成功附带详情;失败原样带回', async () => {
    expect(await call(IPC.IPC_AGENT_SET_SOUL, 'a1', 3)).toEqual({
      success: false,
      error: 'id and content must be strings',
    })
    expect(await call(IPC.IPC_AGENT_SET_RULES, null, 'x')).toEqual({
      success: false,
      error: 'id and content must be strings',
    })
    expect(mocks.service.setSoul).not.toHaveBeenCalled()

    expect(await call(IPC.IPC_AGENT_SET_SOUL, 'a1', '灵魂')).toEqual({
      success: true,
      detail: { id: 'a1', name: 'A' },
    })
    expect(mocks.service.setSoul).toHaveBeenCalledWith('a1', '灵魂')
    expect(await call(IPC.IPC_AGENT_SET_RULES, 'a1', '规则')).toEqual({
      success: true,
      detail: { id: 'a1', name: 'A' },
    })
    expect(mocks.service.setRules).toHaveBeenCalledWith('a1', '规则')

    mocks.service.setRules.mockReturnValueOnce({ success: false, error: 'bad id' })
    expect(await call(IPC.IPC_AGENT_SET_RULES, '../x', '规则')).toEqual({
      success: false,
      error: 'bad id',
    })
  })

  it('runManual: id 空 / prompt 非字符串 / 空 / Agent 不存在 → 失败且不启动', async () => {
    expect(await call(IPC.IPC_AGENT_RUN_MANUAL, '', 'hi')).toEqual({
      success: false,
      message: 'id must be a non-empty string',
    })
    expect(await call(IPC.IPC_AGENT_RUN_MANUAL, 'a1', 9)).toEqual({
      success: false,
      message: 'prompt must be a string',
    })
    expect(await call(IPC.IPC_AGENT_RUN_MANUAL, 'a1', '')).toEqual({
      success: false,
      message: 'prompt cannot be empty',
    })
    expect(await call(IPC.IPC_AGENT_RUN_MANUAL, 'ghost', 'hi')).toEqual({
      success: false,
      message: 'Agent not found: ghost',
    })
    expect(mocks.service.runAgent).not.toHaveBeenCalled()
  })

  it('runManual: 合法 → 立即回「已启动」;chatSessionId 有才带;runAgent 之后失败只记日志,不变成没人处理的拒绝', async () => {
    mocks.service.runAgent.mockImplementationOnce(() => Promise.reject(new Error('boom')))
    expect(await call(IPC.IPC_AGENT_RUN_MANUAL, 'a1', '你好', undefined, 'sess-1')).toEqual({
      success: true,
      message: 'Agent execution started',
      id: 'a1',
    })
    expect(mocks.service.runAgent).toHaveBeenCalledWith('a1', '你好', mocks.win, undefined, 'ui', {
      chatSessionId: 'sess-1',
    })
    await flush()
    expect(errorLog).toHaveBeenCalled()

    await call(IPC.IPC_AGENT_RUN_MANUAL, 'a1', '再来', [{ role: 'user', content: '你好' }])
    expect(mocks.service.runAgent).toHaveBeenLastCalledWith(
      'a1',
      '再来',
      mocks.win,
      [{ role: 'user', content: '你好' }],
      'ui',
      undefined,
    )
  })

  it('abort: 在跑 → 已中止;没在跑 → 如实说;抛错回失败信封', async () => {
    expect(await call(IPC.IPC_AGENT_ABORT, 'a1')).toEqual({
      success: true,
      message: 'Agent aborted',
    })
    mocks.service.abortAgent.mockResolvedValueOnce(false)
    expect(await call(IPC.IPC_AGENT_ABORT, 'a1')).toEqual({
      success: false,
      message: 'Agent not running',
    })
    mocks.service.abortAgent.mockRejectedValueOnce(new Error('nope'))
    expect(await call(IPC.IPC_AGENT_ABORT, 'a1')).toEqual({ success: false, message: 'nope' })
    expect(mocks.service.abortAgent).toHaveBeenLastCalledWith('a1', mocks.win)
  })
})

// =============================================================
// runManual 与对话附件: 走 Web 桥的界面(手机、局域网浏览器、同样走桥的桌面主窗口)上,
// 回形针选出来的文件只有不透明 fileId。交给模型运行之前换成上传暂存文件的真实路径。
// =============================================================
describe('agent-handlers runManual — 对话附件的 fileId 换成真实路径', () => {
  /** resolvedPath: 文件平面解析时会做 realpath, 与登记时的写法可以不一样(Windows CI 的 8.3 短名、macOS 的 /var 链接) */
  async function stageUpload(ownerClientId: string) {
    const uploadsDir = await tempDirAsync('ea-run-manual-refs-')
    const absolutePath = path.join(uploadsDir, '作业1.jpg')
    await fsp.writeFile(absolutePath, 'not-a-real-jpeg')
    const fileId = newFileId()
    await registerUploadedFile({ fileId, absolutePath, ownerClientId, uploadsDir })
    return { fileId, absolutePath, resolvedPath: await fsp.realpath(absolutePath), uploadsDir }
  }
  const webEvent = (clientId: string, uploadsDir: string) => ({ webUi: true, clientId, uploadsDir })

  it('属于这次调用的 fileId: 换成真实路径再交给模型', async () => {
    const up = await stageUpload('c1')
    await callWith(
      webEvent('c1', up.uploadsDir),
      IPC.IPC_AGENT_RUN_MANUAL,
      'a1',
      `帮我改了\n绝对路径: ${up.fileId}`,
      undefined,
      'sess-1',
    )
    expect(mocks.service.runAgent).toHaveBeenCalledWith(
      'a1',
      `帮我改了\n绝对路径: ${up.resolvedPath}`,
      mocks.win,
      undefined,
      'ui',
      { chatSessionId: 'sess-1' },
    )
  })

  it('不是这个连接上传的: 不换, 原样交给模型并在末尾说明', async () => {
    const up = await stageUpload('someone-else')
    await callWith(webEvent('c1', up.uploadsDir), IPC.IPC_AGENT_RUN_MANUAL, 'a1', `绝对路径: ${up.fileId}`)
    const prompt = (mocks.service.runAgent.mock.calls as unknown[][])[0]?.[1] as string
    expect(prompt).toContain(`绝对路径: ${up.fileId}`)
    expect(prompt).toContain(UNAVAILABLE_UPLOAD_NOTE)
    expect(prompt).not.toContain(up.absolutePath)
    expect(prompt).not.toContain(up.resolvedPath)
  })

  it('不走桥的调用(没有连接身份): 根本不去解析, 原样交给模型', async () => {
    // 事件里特意带一个暂存目录、但不带 webUi 标记: 去了也解析不了, 只会多出一句「附件读不到」——
    // 不带的话默认目录在这个测试环境里取不到, 会走兜底原样返回, 分辨不出那道判断在不在
    const materialize = vi.spyOn(uploadRefs, 'materializeUploadRefs')
    const up = await stageUpload('c1')
    await callWith({ uploadsDir: 'C:/not-a-web-event' }, IPC.IPC_AGENT_RUN_MANUAL, 'a1', `绝对路径: ${up.fileId}`)
    expect(materialize).not.toHaveBeenCalled()
    expect(mocks.service.runAgent).toHaveBeenCalledWith(
      'a1',
      `绝对路径: ${up.fileId}`,
      mocks.win,
      undefined,
      'ui',
      undefined,
    )
  })

  it('解析这一步自己出错: 不影响这一轮对话, 原样的文字照旧交给模型', async () => {
    const up = await stageUpload('c1')
    vi.spyOn(uploadRefs, 'materializeUploadRefs').mockRejectedValueOnce(new Error('磁盘读不出来'))
    await callWith(webEvent('c1', up.uploadsDir), IPC.IPC_AGENT_RUN_MANUAL, 'a1', `绝对路径: ${up.fileId}`)
    expect(mocks.service.runAgent).toHaveBeenCalledWith(
      'a1',
      `绝对路径: ${up.fileId}`,
      mocks.win,
      undefined,
      'ui',
      undefined,
    )
  })
})
