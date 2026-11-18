// =============================================================
// adapters/weixin/reply-session — 微信无流式;update 忽略,finalize 一次性发送
// =============================================================

import type { ReplySession } from '@shared/types'
import type { ILinkClient } from './ilink-client'
import type { WeixinDeliveryInfo } from './parsing'

export function createWeixinReplySession(
  client: ILinkClient,
  delivery: WeixinDeliveryInfo,
): ReplySession {
  let finished = false
  let lastText = ''

  return {
    async update(fullText: string) {
      if (finished) return
      lastText = fullText
      // streamingKind=none: 不中途推送
    },
    async finalize(finalText: string) {
      if (finished) return
      const text = (finalText || lastText || '').trim()
      if (!text) {
        finished = true
        return
      }
      // batch107: 发送成功后才闩死 — 原先置 finished 再 await,发送失败后
      // pipeline 兜底 session.fail 被 finished 挡掉,用户无回复也无报错。
      await client.sendText(delivery.toUserId, text, delivery.contextToken)
      finished = true
    },
    async fail(errorText: string) {
      if (finished) return
      finished = true
      const text = (errorText || '处理失败,请稍后重试').trim()
      try {
        await client.sendText(delivery.toUserId, text, delivery.contextToken)
      } catch {
        /* 失败收尾尽力 */
      }
    },
  }
}
