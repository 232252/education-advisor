// =============================================================
// batch 76 — 邮件 8-bit GBK 正文不得先 utf8 解码丢字节(数据损坏)
// 缺陷: fetchNew 用 msg.source.toString('utf8') 把原始字节 utf8 化,
// 老式中文客户端 charset=gbk 且无 CTE 的 8-bit 正文非法序列变 U+FFFD;
// mime-text 无编码分支 buf=null 直接用已损坏字符串,decodeCharset 拿不到
// 原字节。家长请假邮件正文乱码,助手对乱码推理。
// 契约: source 按 latin1 保字节,mime-text 无 CTE 分支按 charset 转码。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { EmailChannelAdapter } from '../../../src/main/services/channels/adapters/email/index'

const SENTENCE = '孩子今天发烧请假一天'
// '请假' 的 GBK 字节(用于精确断言关键语义可读)
const GBK_QINGJIA = Buffer.from([0xc7, 0xeb, 0xbc, 0xd9])

function makeClient(source: Buffer) {
  return {
    usable: true,
    fetch: () => ({
      [Symbol.asyncIterator]() {
        let done = false
        return {
          async next() {
            if (done) return { done: true, value: undefined }
            done = true
            return {
              done: false,
              value: {
                uid: 1,
                envelope: { from: [{ address: 'u1@im.wechat', name: '家长' }], subject: '请假', messageId: '<m1>' },
                source,
              },
            }
          },
        }
      },
    }),
    messageFlagsAdd: vi.fn(async () => {}),
  }
}

function makeCtx() {
  return {
    config: {},
    getSecret: vi.fn(async () => ''),
    bridge: { onStatus: vi.fn(), onMessage: vi.fn() },
  }
}

async function inboundText(source: Buffer): Promise<string> {
  const adapter = new EmailChannelAdapter() as unknown as { imap: unknown }
  const client = makeClient(source)
  adapter.imap = client
  const ctx = makeCtx()
  const proto = Object.getPrototypeOf(adapter) as { fetchNew: (c: unknown, cl: unknown) => Promise<void> }
  await proto.fetchNew.call(adapter, ctx, client)
  const calls = (ctx.bridge.onMessage as ReturnType<typeof vi.fn>).mock.calls
  expect(calls.length).toBe(1)
  return String(calls[0][0].text)
}

/** 构造 charset=gbk 无 CTE 的 8-bit 正文(头部 ASCII + GBK 字节正文) */
function gbk8bitSource(): Buffer {
  const headers = Buffer.from(
    ['From: u1@im.wechat', 'Content-Type: text/plain; charset=gbk', '', ''].join('\r\n'),
    'ascii',
  )
  // 正文: "孩子今天发烧" + "请假" + "一天" 的 GBK 字节
  const body = Buffer.concat([
    Buffer.from([0xba, 0xa2, 0xd7, 0xd3, 0xbd, 0xf1, 0xcc, 0xec, 0xb7, 0xa2, 0xc9, 0xd5]), // 孩子今天发烧
    GBK_QINGJIA, // 请假
    Buffer.from([0xd2, 0xbb, 0xcc, 0xec]), // 一天
  ])
  return Buffer.concat([headers, body])
}

describe('email 入站 — GBK 8-bit 正文保字节', () => {
  it('charset=gbk 无 CTE 的 8-bit 中文正文解码可读', async () => {
    const text = await inboundText(gbk8bitSource())
    expect(text).toContain('请假')
    expect(text).toContain(SENTENCE)
    expect(text).not.toContain('\ufffd')
  })

  it('utf8 无 CTE 的 8-bit 中文正文仍可读(回归锚)', async () => {
    const headers = Buffer.from(
      ['From: u1@im.wechat', 'Content-Type: text/plain; charset=utf-8', '', ''].join('\r\n'),
      'ascii',
    )
    const source = Buffer.concat([headers, Buffer.from(SENTENCE, 'utf8')])
    const text = await inboundText(source)
    expect(text).toContain(SENTENCE)
  })

  it('纯 ASCII 无 charset 正文保持原样(回归锚)', async () => {
    const source = Buffer.from(
      ['From: u1@im.wechat', 'Content-Type: text/plain', '', 'plain ascii body'].join('\r\n'),
      'ascii',
    )
    const text = await inboundText(source)
    expect(text).toContain('plain ascii body')
  })
})