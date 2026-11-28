// =============================================================
// batch 85 — 微信游标先持久化后处理,崩溃丢信(数据安全)
// 缺陷1: getupdates 返回即落盘新游标,再逐条 handleIncoming;
// 处理中抛错/进程崩溃 → 重启从新游标续拉,未处理消息永久丢失。
// 契约: 本批消息全部处理(至少入队/明确丢弃)后才持久化游标。
// 缺陷2: dedup.remember 先于 queue.submit,队列满丢弃后同 id
// 重投也被去重跳过 → 消息丢失且无繁忙提示后的补救机会。
// 契约: 队列满丢弃须撤销去重标记(forget),重投可再处理。
// =============================================================

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tempDir } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({
  getUpdates: vi.fn(),
  sendText: vi.fn(async () => {}),
  onPlaceholder: vi.fn(),
  onBatch: vi.fn(async () => {}),
  onDrop: vi.fn(async () => {}),
  // 模块加载期(utils/log/rotation 顶层)就会被调用;默认实现指向哪,见下面 electron 的 mock 工厂
  getPath: vi.fn(),
  runAgentStreaming: vi.fn(),
}))

// 模块加载期就会调 getPath,所以工厂里就把默认目录建好:整个文件共用、文件跑完再删。
// 以前它是系统临时目录里一个固定名字的目录(wx-cursor-default),每跑一轮留一轮。
vi.mock('electron', async () => {
  const [{ tempDir }, { join: joinPath }] = await Promise.all([import('./helpers/temp-dir'), import('node:path')])
  const logDir = tempDir('wx-cursor-default-', { scope: 'file' })
  mocks.getPath.mockImplementation((n: string) => joinPath(logDir, n))
  return {
    app: { getPath: mocks.getPath, isPackaged: false },
  }
})

let userDataDir = ''
vi.mock('../../src/main/services/channels/adapters/weixin/ilink-client', () => ({
  ILinkClient: class {
    getUpdates = mocks.getUpdates
    sendText = mocks.sendText
  },
}))
vi.mock('../../src/main/services/channels/bridge/pipeline', () => ({
  createChannelPipeline: () => ({
    onPlaceholder: mocks.onPlaceholder,
    onBatch: mocks.onBatch,
    onDrop: mocks.onDrop,
  }),
}))
vi.mock('../../src/main/services/channels/bridge/agent-runner', () => ({
  runAgentStreaming: mocks.runAgentStreaming,
}))
vi.mock('../../src/main/services/channels/bridge/command-context', () => ({
  createCommandContext: () => ({}),
}))
vi.mock('../../src/main/services/channels/adapters/weixin/reply-session', () => ({
  createWeixinReplySession: () => ({ fail: vi.fn(async () => {}) }),
}))
// 解析层可控抛错: 第二条消息解析时崩溃,验证游标尚未推进
vi.mock('../../src/main/services/channels/adapters/weixin/parsing', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/main/services/channels/adapters/weixin/parsing')
    >()
  return {
    ...actual,
    parseWeixinMessage: vi.fn(actual.parseWeixinMessage),
  }
})

import { weixinBotService } from '../../src/main/services/channels/adapters/weixin/connection'
import { parseWeixinMessage } from '../../src/main/services/channels/adapters/weixin/parsing'

function userMsg(id: string, userId: string, text: string, contextToken = 'ctx') {
  return {
    message_type: 1,
    from_user_id: userId,
    context_token: contextToken,
    msg_id: id,
    item_list: [{ type: 1, text_item: { text } }],
  }
}

const cursorPath = () => join(userDataDir, 'channels/weixin/state/cursor.txt')

describe('weixin — 游标持久化时序与丢弃撤销', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    userDataDir = tempDir('wx-cursor-')
    mocks.getPath.mockImplementation((n: string) =>
      n === 'userData' ? userDataDir : join(userDataDir, n),
    )
    mocks.onBatch.mockImplementation(async () => {})
    mocks.onPlaceholder.mockResolvedValue(null)
    mocks.sendText.mockResolvedValue(undefined)
  })
  afterEach(async () => {
    await weixinBotService.stop()
    vi.useRealTimers()
  })

  it('处理第二条时抛错: 游标不得已推进(崩溃重启可重拉)', async () => {
    vi.useFakeTimers()
    const parseMock = vi.mocked(parseWeixinMessage)
    let calls = 0
    parseMock.mockImplementation((raw: unknown) => {
      calls++
      if (calls === 2) throw new Error('boom during handling')
      // 第一条正常解析(用真实实现的结果形状,手工构造最小合法值)
      return {
        inbound: {
          providerMessageId: 'm1',
          chat: { id: 'u1@wx', type: 'p2p' },
          text: 'hi',
          attachments: [],
        },
        delivery: { toUserId: 'u1@wx', contextToken: 'ctx' },
      } as ReturnType<typeof parseWeixinMessage>
    })
    mocks.getUpdates
      .mockResolvedValueOnce({
        msgs: [userMsg('m1', 'u1@wx', 'hi'), userMsg('m2', 'u2@wx', 'yo')],
        get_updates_buf: 'cur-new',
        ret: 0,
      })
      .mockImplementation(() => new Promise(() => {}))
    await weixinBotService.start('tok', null)
    await vi.advanceTimersByTimeAsync(0)
    // 第二条解析抛错 → 整批未完成,游标不得落盘为新值
    const persisted = existsSync(cursorPath()) ? readFileSync(cursorPath(), 'utf8') : ''
    expect(persisted).not.toBe('cur-new')
    parseMock.mockRestore()
  })

  it('全部处理成功: 游标照常落盘(回归锚)', async () => {
    vi.useFakeTimers()
    mocks.getUpdates
      .mockResolvedValueOnce({
        msgs: [userMsg('m1', 'u1@wx', 'hi')],
        get_updates_buf: 'cur-ok',
        ret: 0,
      })
      .mockImplementation(() => new Promise(() => {}))
    await weixinBotService.start('tok', null)
    await vi.advanceTimersByTimeAsync(0)
    expect(readFileSync(cursorPath(), 'utf8')).toBe('cur-ok')
  })

  it('队列满丢弃后同 id 重投: 撤销去重标记,可再处理', async () => {
    vi.useFakeTimers()
    // 批处理挂起 → 16 上限占满
    mocks.onBatch.mockImplementation(() => new Promise(() => {}))
    const filler = Array.from({ length: 16 }, (_, i) => userMsg('f' + i, 'u' + i + '@wx', 'm'))
    const victim = userMsg('victim', 'uv@wx', '重要消息')
    mocks.getUpdates
      .mockResolvedValueOnce({ msgs: [...filler, victim], get_updates_buf: 'c1', ret: 0 })
      // 第二轮重投 victim(队列仍满 → 仍丢弃,但须再次回繁忙而非静默跳过)
      .mockResolvedValueOnce({ msgs: [{ ...victim }], get_updates_buf: 'c2', ret: 0 })
      .mockImplementation(() => new Promise(() => {}))
    await weixinBotService.start('tok', null)
    await vi.advanceTimersByTimeAsync(2100)
    const busyCalls = mocks.sendText.mock.calls.filter(
      (c) => c[0] === 'uv@wx' && String(c[1]).includes('繁忙'),
    )
    // 首轮丢弃回繁忙 + 重投再丢弃须再回繁忙(去重标记已撤销)
    expect(busyCalls.length).toBeGreaterThanOrEqual(2)
  })
})
