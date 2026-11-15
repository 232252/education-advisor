// batch 52 — email extractPlainBody 不解 MIME/base64/QP
// 中文邮件几乎必 base64/QP 编码,原实现把编码原文当正文 →
// 助手对乱码推理。契约: 入站正文解码为可读文本。

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { EmailChannelAdapter } from '../../../src/main/services/channels/adapters/email/index'

const SENTENCE = '孩子今天发烧请假一天'

function b64(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64')
}

function qp(s: string): string {
  return Array.from(Buffer.from(s, 'utf8'))
    .map((b) => '=' + b.toString(16).toUpperCase().padStart(2, '0'))
    .join('')
}

function makeClient(source: string) {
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
                source: Buffer.from(source, 'utf8'),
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

async function inboundText(source: string): Promise<string> {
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

describe('email 入站正文 — MIME 解码', () => {
  it('base64 编码的中文正文解码为可读文本', async () => {
    const raw = [
      'From: u1@im.wechat',
      'Subject: =?UTF-8?B?6K+35YGH?=',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(SENTENCE),
    ].join('\r\n')
    const text = await inboundText(raw)
    expect(text).toContain(SENTENCE)
    expect(text).not.toContain(b64(SENTENCE))
  })

  it('quoted-printable 编码的中文正文解码为可读文本', async () => {
    const raw = [
      'From: u1@im.wechat',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      qp(SENTENCE),
    ].join('\r\n')
    const text = await inboundText(raw)
    expect(text).toContain(SENTENCE)
  })

  it('multipart/alternative 取 text/plain 段并解码', async () => {
    const raw = [
      'From: u1@im.wechat',
      'Content-Type: multipart/alternative; boundary="BOUND42"',
      '',
      '--BOUND42',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(SENTENCE),
      '--BOUND42',
      'Content-Type: text/html; charset=utf-8',
      '',
      `<html><body>${SENTENCE}</body></html>`,
      '--BOUND42--',
    ].join('\r\n')
    const text = await inboundText(raw)
    expect(text).toContain(SENTENCE)
    expect(text).not.toContain('BOUND42')
    expect(text).not.toContain('<html>')
  })

  it('未编码的纯文本正文保持原样(既有行为)', async () => {
    const raw = ['From: u1@im.wechat', 'Content-Type: text/plain', '', 'plain ascii body'].join('\r\n')
    const text = await inboundText(raw)
    expect(text).toContain('plain ascii body')
  })
})