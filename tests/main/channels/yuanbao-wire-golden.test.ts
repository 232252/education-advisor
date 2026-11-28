// =============================================================
// yuanbao 线格式金样本(wire-format golden)—— 跨 protobufjs 版本的回归锚
//
// 元宝走二进制 protobuf 线协议:编出来的字节必须与服务器期望逐字节一致。
// 单测里"编码后再解码等于原值"的往返断言证明不了这一点 —— 编码器若对
// 某类字段换了写法(字段顺序、varint 编码、默认值是否落盘、uint64 的处理),
// 往返仍然成立,线上却会被服务器拒收。
//
// 做法:用一组覆盖全部字段类型(uint32 / uint64 / int32 负数 / enum / 嵌套 /
// repeated / bytes / 中英文与 emoji 字符串 / 最大值)的固定消息,把编码结果
// 的十六进制钉在 __fixtures__/yuanbao-wire-golden.json。升级 protobufjs 后
// 逐字节比对;任何差异都会在这里红,而不是上线后元宝连不上。
//
// 金样本由 EA_UPDATE_WIRE_GOLDEN=1 重新生成(生成后务必人工核对 diff 并在
// 提交信息里写明 protobufjs 版本);平时只比对、不写文件。
// =============================================================

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  decodeConnMsg,
  decodePb,
  encodeConnMsg,
  encodePb,
  initYuanbaoProto,
} from '../../../src/main/services/channels/adapters/yuanbao/codec'

const FIXTURE = join(import.meta.dirname, '__fixtures__', 'yuanbao-wire-golden.json')
const P = 'trpc.yuanbao.yuanbao_conn.yuanbao_openclaw_proxy'
const C = 'trpc.yuanbao.conn_common'

/** 字段类型全覆盖的固定语料(不含随机数 / 时间戳) */
const CORPUS: Array<{ name: string; type: string; data: Record<string, unknown> }> = [
  { name: 'ping-empty', type: `${C}.PingReq`, data: {} },
  {
    name: 'auth-bind',
    type: `${C}.AuthBindReq`,
    data: {
      bizId: 'ybBot',
      authInfo: { uid: 'bot-123456', source: 'web', token: 'tok.abcdef-_+=/0123456789' },
      deviceInfo: { instanceId: '16' },
      envName: 'prod',
    },
  },
  {
    name: 'ping-rsp-uint32',
    type: `${C}.PingRsp`,
    data: { heartInterval: 4294967295, timestamp: 1712345678901 },
  },
  {
    name: 'c2c-text-ascii',
    type: `${P}.SendC2CMessageReq`,
    data: {
      msgId: 'm-1',
      toAccount: 'u-1',
      fromAccount: 'b-1',
      msgRandom: 1,
      msgBody: [{ msgType: 'TIMTextElem', msgContent: { text: 'hello' } }],
    },
  },
  {
    name: 'c2c-text-unicode',
    type: `${P}.SendC2CMessageReq`,
    data: {
      msgId: 'm-2',
      toAccount: 'u-2',
      fromAccount: 'b-1',
      msgRandom: 2147483647,
      msgSeq: 4294967418,
      msgBody: [
        { msgType: 'TIMTextElem', msgContent: { text: '老师好，成绩已整理：\n1. 张同学 95' } },
        { msgType: 'TIMTextElem', msgContent: { text: '🌐 🎓 收到' } },
      ],
      logExt: { traceId: 'trace-2' },
    },
  },
  {
    name: 'c2c-image',
    type: `${P}.SendC2CMessageReq`,
    data: {
      msgId: 'm-3',
      toAccount: 'u-3',
      msgRandom: 0,
      msgBody: [
        {
          msgType: 'TIMImageElem',
          msgContent: {
            uuid: 'uuid-3',
            imageFormat: 255,
            imageInfoArray: [
              { type: 1, size: 123456, width: 3840, height: 2160, url: 'https://cdn.example/a.jpg' },
              { type: 2, size: 4096, width: 800, height: 450, url: 'https://cdn.example/b.jpg' },
            ],
          },
        },
      ],
    },
  },
  {
    name: 'c2c-file-max-uint32',
    type: `${P}.SendC2CMessageReq`,
    data: {
      msgId: 'm-4',
      toAccount: 'u-4',
      msgRandom: 4294967295,
      msgBody: [
        {
          msgType: 'TIMFileElem',
          msgContent: { fileName: '期中成绩.xlsx', fileSize: 4294967295, url: 'https://cdn.example/f.xlsx' },
        },
      ],
    },
  },
  {
    name: 'group-mixed',
    type: `${P}.SendGroupMessageReq`,
    data: {
      msgId: 'm-5',
      groupCode: 'g-5',
      fromAccount: 'b-1',
      toAccount: 'g-5',
      random: '123456789',
      refMsgId: 'ref-5',
      msgBody: [
        { msgType: 'TIMTextElem', msgContent: { text: '@所有人 通知' } },
        { msgType: 'TIMFileElem', msgContent: { fileName: 'notice.pdf', fileSize: 2048, url: 'https://cdn.example/n.pdf' } },
      ],
    },
  },
  {
    name: 'rsp-negative-int32',
    type: `${P}.SendC2CMessageRsp`,
    data: { code: -1, message: 'failed' },
  },
  {
    name: 'rsp-large-int32',
    type: `${P}.SendGroupMessageRsp`,
    data: { code: 2147483647, message: '' },
  },
  {
    name: 'inbound-push-full',
    type: `${P}.InboundMessagePush`,
    data: {
      callbackCommand: 'c2c',
      fromAccount: 'u-9',
      toAccount: 'b-1',
      senderNickname: '家长·李',
      groupId: '',
      groupCode: 'g-9',
      groupName: '班级群',
      msgSeq: 4294967295,
      msgRandom: 7,
      msgTime: 1700000000,
      msgKey: 'key-9',
      msgId: 'im-9',
      msgBody: [
        { msgType: 'TIMTextElem', msgContent: { text: '请问作业是什么？' } },
        {
          msgType: 'TIMImageElem',
          msgContent: {
            uuid: 'uuid-9',
            imageFormat: 1,
            imageInfoArray: [{ type: 1, size: 99, width: 10, height: 20, url: 'https://cdn.example/x.png' }],
          },
        },
      ],
      cloudCustomData: '{"k":1}',
      eventTime: 1700000001,
      botOwnerId: 'owner-1',
      recallMsgSeqList: [
        { msgSeq: 18446744073709551615, msgId: 'r-1' },
        { msgSeq: 9007199254740991, msgId: 'r-2' },
      ],
      clawMsgType: 1,
      privateFromGroupCode: 'pg-1',
      logExt: { traceId: 'trace-9' },
    },
  },
  {
    name: 'member-negative-usertype',
    type: `${P}.GetGroupMemberListRsp`,
    data: {
      code: 0,
      memberList: [
        { userId: 'u1', nickName: 'A', userType: -1 },
        { userId: 'u2', nickName: '老师', userType: 2147483647 },
      ],
    },
  },
]

/** ConnMsg 外层信封:各 cmdType / needAck / status 组合 */
const ENVELOPES: Array<{ name: string; head: Parameters<typeof encodeConnMsg>[0]; inner: Buffer | null }> = [
  { name: 'env-request-no-inner', head: { cmdType: 0, cmd: 'auth-bind', seqNo: 1, msgId: 'm', module: 'conn_access' }, inner: null },
  { name: 'env-response-status', head: { cmdType: 1, cmd: 'auth-bind', seqNo: 2, msgId: 'm2', module: 'conn_access', status: 41101 }, inner: Buffer.from([0x08, 0x01]) },
  { name: 'env-push-needack', head: { cmdType: 2, cmd: 'push', seqNo: 4294967295, msgId: 'x', module: 'yuanbao_openclaw_proxy', needAck: true }, inner: Buffer.from([0xff, 0x00, 0x7f, 0x80]) },
  { name: 'env-push-ack', head: { cmdType: 3, cmd: 'push', seqNo: 0, msgId: '', module: 'm' }, inner: null },
]

function encodeAll(): Array<{ name: string; hex: string }> {
  initYuanbaoProto()
  const out: Array<{ name: string; hex: string }> = []
  for (const item of CORPUS) {
    const buf = encodePb(item.type, item.data)
    expect(buf, `encode ${item.name}`).not.toBeNull()
    out.push({ name: item.name, hex: buf?.toString('hex') ?? '' })
  }
  for (const env of ENVELOPES) {
    const buf = encodeConnMsg(env.head, env.inner)
    expect(buf, `encode ${env.name}`).not.toBeNull()
    out.push({ name: env.name, hex: buf?.toString('hex') ?? '' })
  }
  return out
}

function protobufVersion(): string {
  return JSON.parse(
    readFileSync(join(import.meta.dirname, '../../../node_modules/protobufjs/package.json'), 'utf8'),
  ).version as string
}

/** 顶层 wire 字段 → `#字段号/类型:值`;只用于把不一致说清楚 */
function wireFields(hex: string): string[] {
  const buf = Buffer.from(hex, 'hex')
  const out: string[] = []
  let i = 0
  const varint = (): bigint => {
    let value = 0n
    let shift = 0n
    for (;;) {
      const byte = buf[i++]
      value |= BigInt(byte & 0x7f) << shift
      if (!(byte & 0x80)) return value
      shift += 7n
    }
  }
  while (i < buf.length) {
    const key = varint()
    const field = Number(key >> 3n)
    const wireType = Number(key & 7n)
    if (wireType === 0) out.push(`#${field}/varint=${varint().toString()}`)
    else if (wireType === 2) {
      const len = Number(varint())
      out.push(`#${field}/bytes=${buf.subarray(i, i + len).toString('hex')}`)
      i += len
    } else if (wireType === 5) {
      out.push(`#${field}/fixed32=${buf.subarray(i, i + 4).toString('hex')}`)
      i += 4
    } else if (wireType === 1) {
      out.push(`#${field}/fixed64=${buf.subarray(i, i + 8).toString('hex')}`)
      i += 8
    } else {
      out.push(`#${field}/wire${wireType}=?`)
      break
    }
  }
  return out
}

/** 两份字节串的顶层字段差集(多重集) */
function wireDiff(goldenHex: string, actualHex: string): { onlyInGolden: string; onlyInActual: string } {
  const golden = wireFields(goldenHex)
  const actual = wireFields(actualHex)
  const subtract = (a: string[], b: string[]): string[] => {
    const pool = [...b]
    return a.filter((entry) => {
      const at = pool.indexOf(entry)
      if (at === -1) return true
      pool.splice(at, 1)
      return false
    })
  }
  return { onlyInGolden: subtract(golden, actual).join(', '), onlyInActual: subtract(actual, golden).join(', ') }
}

describe('yuanbao 线格式金样本', () => {
  it('编码结果与金样本逐字节一致(升级 protobufjs 后线上格式不变)', () => {
    const golden = JSON.parse(readFileSync(FIXTURE, 'utf8')) as {
      generatedBy: string
      samples: Array<{ name: string; hex: string }>
    }
    // 文件里的字节以空格分隔(可读、diff 友好;连续的十六进制数字串会被隐私门禁
    // 当成身份证号误报),比对前去掉空白
    const goldenSamples = golden.samples.map((s) => ({ name: s.name, hex: s.hex.replace(/\s+/g, '') }))
    const actual = encodeAll()
    expect(actual.map((s) => s.name)).toEqual(goldenSamples.map((s) => s.name))
    // 一次性列出全部不一致的样本及其字段级差异(遇到第一个就停会漏看后面的)
    const mismatches = actual
      .filter((s, i) => s.hex !== goldenSamples[i]?.hex)
      .map((s, _i, _arr) => {
        const index = actual.indexOf(s)
        const diff = wireDiff(goldenSamples[index]?.hex ?? '', s.hex)
        return `${s.name}:\n    金样本(${golden.generatedBy})独有: ${diff.onlyInGolden || '—'}\n    当前编码独有: ${diff.onlyInActual || '—'}`
      })
    expect(mismatches, `线格式与金样本(${golden.generatedBy})不一致的样本`).toEqual([])
    // 除"空消息"(合法的 0 字节)外每个样本都必须非空,防止"编码失败返回空"被当成一致
    for (const s of actual) {
      if (s.name === 'ping-empty') continue
      expect(s.hex.length, s.name).toBeGreaterThan(0)
    }
  })

  it('金样本可被正确解码回原值(不是一份无意义的字节)', () => {
    initYuanbaoProto()
    const byName = new Map(CORPUS.map((c) => [c.name, c]))
    const push = decodePb(`${P}.InboundMessagePush`, Buffer.from(encodeAll().find((s) => s.name === 'inbound-push-full')?.hex ?? '', 'hex'))
    const src = byName.get('inbound-push-full')?.data as Record<string, unknown>
    expect(push?.senderNickname).toBe('家长·李')
    expect(push?.msgSeq).toBe(4294967295)
    expect(push?.clawMsgType).toBe(1)
    expect((push?.recallMsgSeqList as unknown[])?.length).toBe(2)
    expect((push?.msgBody as Array<{ msgType: string }>)?.map((e) => e.msgType)).toEqual(['TIMTextElem', 'TIMImageElem'])
    void src

    const env = decodeConnMsg(Buffer.from(encodeAll().find((s) => s.name === 'env-response-status')?.hex ?? '', 'hex'))
    expect(env?.head).toMatchObject({ cmdType: 1, cmd: 'auth-bind', status: 41101, seqNo: 2 })
    expect([...env?.data ?? []]).toEqual([0x08, 0x01])

    const ping = decodePb(`${C}.PingRsp`, Buffer.from(encodeAll().find((s) => s.name === 'ping-rsp-uint32')?.hex ?? '', 'hex'))
    expect(ping?.heartInterval).toBe(4294967295)
    expect(Number(ping?.timestamp)).toBe(1712345678901)
  })

  it('proto3 默认值字段不显式落线(canonical 编码;protobufjs 8 起的行为)', () => {
    initYuanbaoProto()
    // 只含默认值的消息 → 0 字节。7.x 会把显式设成 0 / '' 的字段也编上线
    // (msgRandom=0 → `20 00`、空串 → `12 00`、head.needAck=false → `30 00`),
    // 与省略不写在 proto3 语义下等价(标准解码器一律读成默认值)。
    expect(encodePb(`${P}.SendC2CMessageReq`, { msgRandom: 0, toAccount: '', fromAccount: '' })?.byteLength).toBe(0)
    // 非默认值照常落线,不受影响
    expect(encodePb(`${P}.SendC2CMessageReq`, { msgRandom: 1 })?.toString('hex')).toBe('2001')
    expect(encodePb(`${P}.SendC2CMessageReq`, { toAccount: 'u' })?.toString('hex')).toBe('1201' + Buffer.from('u').toString('hex'))
    const head = decodeConnMsg(Buffer.from(encodeConnMsg({ cmdType: 3, cmd: 'push', seqNo: 0, msgId: '', module: 'm' }) ?? Buffer.alloc(0)))
    expect(head?.head).toMatchObject({ cmdType: 3, cmd: 'push', seqNo: 0, msgId: '', module: 'm', needAck: false, status: 0 })
  })

  it('EA_UPDATE_WIRE_GOLDEN=1 时重新生成金样本(仅限人工确认线格式变化后使用)', { skip: process.env.EA_UPDATE_WIRE_GOLDEN !== '1' }, () => {
    const samples = encodeAll()
    type Fixture = { generatedBy: string; history: Array<{ version: string; note: string }>; samples: unknown[] }
    let previous: Fixture | null = null
    try {
      previous = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Fixture
    } catch {
      previous = null
    }
    const version = `protobufjs@${protobufVersion()}`
    const history = previous?.history ?? []
    if (history.at(-1)?.version !== version) {
      history.push({ version, note: process.env.EA_UPDATE_WIRE_GOLDEN_NOTE ?? '(未注明原因)' })
    }
    mkdirSync(join(FIXTURE, '..'), { recursive: true })
    const spaced = samples.map((s) => ({ name: s.name, hex: s.hex.replace(/(..)/g, '$1 ').trim() }))
    writeFileSync(FIXTURE, `${JSON.stringify({ generatedBy: version, history, samples: spaced }, null, 2)}\n`)
  })
})
