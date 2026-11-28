// =============================================================
// 飞书 QwenPaw 对齐(合并自 feat/connection-center-more-channels):ACL / 入站
// 解析 / 出站媒体标记 / 入站合并 / manifest 字段。
//
// 合并适配:分支的 parseIncomingMessage 只看「mentions 非空」就当作 @了机器人,
// 而主线后来修成了「必须 @到机器人**本人**且身份未知时保守忽略」(fail-closed)。
// 合并后默认口径以主线为准,分支的 requireMention 开关只在**显式 false** 时放行。
// =============================================================

import { afterEach, describe, expect, it, vi } from 'vitest'

// 被测模块连带导入日志等主进程件,后者在模块加载期用 app.getPath('userData')
// 构造目录;测试环境没有 electron,这里给出与其它渠道测试一致的桩。
vi.hoisted(() => {
  if (!process.resourcesPath) {
    Object.defineProperty(process, 'resourcesPath', { value: process.cwd(), configurable: true })
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { checkAcl, policyFromConfig } from '../../../src/main/services/channels/adapters/_shared/acl'
import {
  InboundDebouncer,
  mergeTextMessages,
} from '../../../src/main/services/channels/adapters/_shared/debounce'
import { parseFeishuOutboundMediaMarkers } from '../../../src/main/services/channels/adapters/feishu/outbound'
import { parseIncomingMessage } from '../../../src/main/services/channels/adapters/feishu/parsing'
import { feishuManifest } from '../../../src/main/services/channels/adapters/feishu/manifest'

describe('feishu ACL (QwenPaw parity)', () => {
  it('allowlist + allowGroups=false → group deny', () => {
    let p = policyFromConfig({
      allowFrom: 'ou_alice',
      aclDm: 'allowlist',
      aclGroup: 'open',
      requireMention: true,
    })
    p = { ...p, group: 'deny' }
    expect(checkAcl(p, { chatType: 'p2p', senderId: 'ou_alice' }).decision).toBe('allow')
    expect(checkAcl(p, { chatType: 'p2p', senderId: 'ou_eve' }).decision).toBe('deny')
    expect(
      checkAcl(p, { chatType: 'group', senderId: 'ou_alice', chatId: 'oc_g', mentioned: true })
        .decision,
    ).toBe('deny')
  })

  it('requireMention blocks unmentioned group', () => {
    const p = policyFromConfig({ requireMention: true, aclGroup: 'open' })
    expect(
      checkAcl(p, { chatType: 'group', senderId: 'ou_a', chatId: 'oc_g', mentioned: false })
        .decision,
    ).toBe('deny')
    expect(
      checkAcl(p, { chatType: 'group', senderId: 'ou_a', chatId: 'oc_g', mentioned: true })
        .decision,
    ).toBe('allow')
  })
})

describe('feishu parseIncomingMessage', () => {
  /** 一条群聊 text 事件;mentions 可配 */
  function groupEvent(mentions?: unknown[], text = 'hi') {
    return {
      message: {
        message_id: 'om_1',
        chat_id: 'oc_g',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text }),
        ...(mentions ? { mentions } : {}),
      },
      sender: { sender_id: { open_id: 'ou_user' } },
    }
  }
  const atBot = [{ key: '@_user_1', name: 'bot', id: { open_id: 'ou_bot' } }]
  const atOther = [{ key: '@_user_1', name: 'someone', id: { open_id: 'ou_other' } }]

  it('returns senderId + mentioned for group @', () => {
    const parsed = parseIncomingMessage(groupEvent(atBot), {
      allowGroups: true,
      botOpenId: 'ou_bot',
      requireMention: true,
    })
    expect(parsed?.senderId).toBe('ou_user')
    expect(parsed?.mentioned).toBe(true)
    expect(parsed?.text).toContain('hi')
  })

  it('drops group without mention when requireMention', () => {
    const parsed = parseIncomingMessage(groupEvent(), {
      botOpenId: 'ou_bot',
      requireMention: true,
    })
    expect(parsed).toBeNull()
  })

  // 合并适配 —— 主线 fail-closed 口径不得被分支的 requireMention 开关削弱
  it('默认口径: @的是别人(mentions 非空但不含机器人本人)→ 忽略', () => {
    expect(parseIncomingMessage(groupEvent(atOther), { botOpenId: 'ou_bot' })).toBeNull()
    // 分支原实现按「mentions 非空」判定会放行 —— 这里钉死不放行
    expect(parseIncomingMessage(groupEvent(atOther), { botOpenId: 'ou_bot', requireMention: true })).toBeNull()
  })

  it('默认口径: 机器人身份未就绪(无 botOpenId)→ 群聊保守忽略(fail-closed)', () => {
    expect(parseIncomingMessage(groupEvent(atBot), {})).toBeNull()
    expect(parseIncomingMessage(groupEvent(atBot), { requireMention: true })).toBeNull()
  })

  it('显式 requireMention:false: 群聊无需 @ 也放行,mentioned 仍按身份比对', () => {
    const noAt = parseIncomingMessage(groupEvent(), { botOpenId: 'ou_bot', requireMention: false })
    expect(noAt?.mentioned).toBe(false)
    expect(noAt?.text).toContain('hi')
    const at = parseIncomingMessage(groupEvent(atBot), {
      botOpenId: 'ou_bot',
      requireMention: false,
    })
    expect(at?.mentioned).toBe(true)
    // 身份未就绪时同样放行(已显式声明不需要 @,身份不参与判定)
    expect(parseIncomingMessage(groupEvent(), { requireMention: false })?.mentioned).toBe(false)
  })

  it('requireMention:false 不越过 allowGroups=false(群聊总开关仍优先)', () => {
    expect(
      parseIncomingMessage(groupEvent(atBot), { allowGroups: false, requireMention: false }),
    ).toBeNull()
  })

  it('私聊不受 requireMention / 身份影响', () => {
    const dm = {
      message: {
        message_id: 'om_9',
        chat_id: 'oc_u',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hello' }),
      },
      sender: { sender_id: { open_id: 'ou_user' } },
    }
    expect(parseIncomingMessage(dm, {})?.mentioned).toBe(true)
    expect(parseIncomingMessage(dm, { requireMention: false })?.text).toBe('hello')
  })
})

describe('feishu outbound markers', () => {
  it('parses IMAGE/FILE markers', () => {
    const { cleanedText, media } = parseFeishuOutboundMediaMarkers(
      'see [IMAGE: /tmp/a.png] and [FILE: /tmp/b.pdf] ok',
    )
    expect(media).toHaveLength(2)
    expect(media[0]!.kind).toBe('image')
    expect(media[1]!.kind).toBe('file')
    expect(cleanedText).toBe('see  and  ok')
  })
})

describe('feishu inbound debounce', () => {
  afterEach(() => vi.useRealTimers())

  it('merges text within window', async () => {
    vi.useFakeTimers()
    const flushed: Array<{ text?: string }>[] = []
    const d = new InboundDebouncer<{ id: string; text?: string }>({
      keyOf: (x) => x.id,
      windowMs: 80,
      onAppend: mergeTextMessages,
      flush: (_k, items) => flushed.push(items),
    })
    d.push({ id: 'oc_1', text: 'a' })
    d.push({ id: 'oc_1', text: 'b' })
    await vi.advanceTimersByTimeAsync(80)
    expect(flushed[0]![0]!.text).toBe('a\nb')
  })
})

describe('feishu manifest parity fields', () => {
  it('declares ACL + debounce + card-stream', () => {
    const names = feishuManifest.configSchema.map((f) => f.name)
    expect(names).toEqual(
      expect.arrayContaining(['allowFrom', 'aclDm', 'aclGroup', 'requireMention', 'debounceMs']),
    )
    expect(feishuManifest.capabilities.streamingKind).toBe('card-stream')
    expect(feishuManifest.capabilities.receivesFiles).toBe(true)
  })
})
