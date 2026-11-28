// =============================================================
// adapters/feishu/event-handler — im.message.receive_v1 事件回调构造
// H3 不阻塞 ack + message_id 去重 + 排队深度限流(繁忙回复)。
// Sprint4c(合并自 feat/connection-center-more-channels): ACL(_shared/acl)
// + InboundDebouncer + Typing reaction。
// =============================================================

import type * as lark from '@larksuiteoapi/node-sdk'
import { log } from '../../../../utils/logger'
import type { ChatMessageQueue } from '../../runtime/chat-queue'
import type { MessageDedupCache } from '../../runtime/dedup-cache'
import { type AclPolicy, checkAcl } from '../_shared/acl'
import { InboundDebouncer, mergeTextMessages } from '../_shared/debounce'
import {
  type ParsedIncomingMessage,
  parseIncomingMessage,
  SUPPORTED_MESSAGE_TYPES,
} from './parsing'
import { addMessageReaction } from './reactions'
import { sendReply } from './reply'
import type { FeishuMessageEvent } from './types'

/** 事件回调所需依赖(由连接层注入,保持本模块无状态) */
export interface EventHandlerDeps {
  /** 已处理 message_id 去重缓存 */
  dedup: MessageDedupCache
  /** 按会话串行的消息批队列 */
  messageQueue: ChatMessageQueue
  /** 动态获取当前 SDK Client(用于"繁忙"回复) */
  getSdkClient: () => lark.Client | null
  /** M4: 群聊响应开关(channels.feishu.allowGroups;缺省 true) */
  allowGroups?: boolean
  /** 动态获取机器人自身 open_id(群聊@判定用;未就绪返回 undefined → 群聊保守忽略) */
  getBotOpenId?: () => string | undefined
  /** QwenPaw ACL(allowFrom / dm / group / requireMention) */
  acl?: AclPolicy
  /** 入站合并窗口 ms;0 关闭 */
  debounceMs?: number
  /** 可选外部 debouncer(连接层持有,便于 stop 时 clear) */
  debouncer?: InboundDebouncer<ParsedIncomingMessage>
  getAccessToken?: () => Promise<string | null>
  onAccepted?: (parsed: ParsedIncomingMessage) => void
  /**
   * batch202:入站加 Typing 表情 —— 按需开启(默认关)。
   * 飞书本就有秒回占位卡片 + 流式卡片;表情是重复提示,每条消息多两次 API 调用,
   * 且 Typing 不会被移除(每条消息最后挂两个表情)。
   */
  typingReaction?: boolean
}

/**
 * 入队(H3:排队深度上限,防止突发消息撑爆内存/回复严重滞后)。
 * 队列满时回"繁忙"并**撤销去重标记**(batch96):飞书至少一次投递,重投同
 * message_id 原被「已见」静默跳过,消息丢失无补救(weixin batch85 同型)。
 */
function enqueue(deps: EventHandlerDeps, parsed: ParsedIncomingMessage): void {
  deps.onAccepted?.(parsed)
  if (!deps.messageQueue.submit({ parsed })) {
    log(
      'warn',
      'feishu-bot',
      `pending queue full (${deps.messageQueue.pendingCount}), drop message`,
    )
    deps.dedup.forget(parsed.messageId)
    void sendReply(deps.getSdkClient(), parsed.messageId, '当前消息处理繁忙,请稍后再发。').catch(
      () => {},
    )
  }
}

/**
 * 构造 im.message.receive_v1 事件回调。
 * H3 修复: 不在事件回调里 await 处理完成 — SDK 在 dispatcher.invoke 返回后才发 ack,
 * agent 运行可达数分钟,阻塞 ack 会致飞书服务器超时重推(消息被重复处理)。
 * 回调同步:去重 → 解析 → ACL → (合并窗口 | 入队) → 立即返回,让 SDK 立刻 ack。
 */
export function createMessageReceiveHandler(
  deps: EventHandlerDeps,
): (data: FeishuMessageEvent) => void {
  const requireMention = deps.acl?.requireMention !== false
  return (data: FeishuMessageEvent): void => {
    const messageId = data.message?.message_id
    // H3 修复: 去重 — 飞书至少一次投递,重投的 message_id 相同,直接跳过
    if (messageId && deps.dedup.has(messageId)) {
      log('info', 'feishu-bot', `duplicate message ${messageId}, skip`)
      return
    }
    if (messageId) deps.dedup.remember(messageId)

    // 解析(同步):text/post/file/image;群聊未 @机器人本人/空消息返回 null
    const parsed = parseIncomingMessage(data, {
      allowGroups: deps.allowGroups !== false,
      botOpenId: deps.getBotOpenId?.(),
      requireMention,
    })
    if (!parsed) {
      const msgType = data.message?.message_type ?? 'unknown'
      if (!SUPPORTED_MESSAGE_TYPES.has(msgType)) {
        log('info', 'feishu-bot', `ignore unsupported message_type=${msgType}`)
      }
      return
    }

    if (deps.acl) {
      const chatType = parsed.chatType === 'p2p' ? 'p2p' : 'group'
      const decision = checkAcl(deps.acl, {
        chatType,
        senderId: parsed.senderId || parsed.chatId,
        chatId: parsed.chatId,
        mentioned: parsed.mentioned,
      })
      if (decision.decision !== 'allow') {
        log(
          'info',
          'feishu-bot',
          `acl ${decision.decision} (${decision.reason ?? ''}) sender=${parsed.senderId}`,
        )
        return
      }
    }

    // 表情提示(按需开启):入站后加 Typing(飞书无原生 typing API)
    if (deps.typingReaction) {
      addMessageReaction(deps.getSdkClient(), parsed.messageId, 'Typing', deps.getAccessToken)
    }

    const debouncer = deps.debouncer
    const debounceMs = Math.max(0, Number(deps.debounceMs ?? 0) || 0)
    if (debouncer && debounceMs > 0) {
      debouncer.push(parsed)
      return
    }
    enqueue(deps, parsed)
  }
}

/** 连接层构造入站 debouncer(媒体旁路合并,对齐微信/QwenPaw) */
export function createFeishuInboundDebouncer(
  flushOne: (item: ParsedIncomingMessage) => void,
  windowMs: number,
): InboundDebouncer<ParsedIncomingMessage> {
  return new InboundDebouncer({
    keyOf: (item) => item.chatId || item.senderId || item.messageId,
    windowMs,
    onAppend: (existing, incoming) => {
      if (
        (incoming.attachments?.length ?? 0) > 0 ||
        existing.some((e) => (e.attachments?.length ?? 0) > 0)
      ) {
        return [...existing, incoming]
      }
      return mergeTextMessages(existing, incoming)
    },
    flush: (_key, items) => {
      for (const item of items) flushOne(item)
    },
  })
}
