// =============================================================
// adapters/weixin/outbound — 文本 + [IMAGE]/[FILE] 标记 + OutboundMediaRef 统一出站
// =============================================================

import path from 'node:path'
import type { OutboundMediaRef } from '@shared/types'
import { errText } from '../../../../utils/err-text'
import { log } from '../../../../utils/logger'
import {
  appendMediaFailureNote,
  describeMediaFailure,
  isHttpUrl,
  parseOutboundMediaMarkers,
} from '../_shared/outbound-media'
import type { ILinkClient } from './ilink-client'
import { sendFileMessage, sendImageMessage } from './media'
import type { WeixinDeliveryInfo } from './parsing'

// batch198: 标记解析收敛到 _shared/outbound-media(四渠道各写一份的重复实现);
// 保留原名 re-export,既有 import 与测试零改动。
export { parseOutboundMediaMarkers as parseWeixinOutboundMediaMarkers } from '../_shared/outbound-media'

/**
 * 统一微信出站:先发显式/标记媒体,再发剩余文本。
 * streamingKind=none 下 finalize 已是整段合并,无需再做 QwenPaw 式 outbound message_merge 缓冲。
 *
 * batch198:
 * - 微信 iLink 只能发本地文件(上传走 CDN),http(s) 来源的标记不当媒体、原样留在
 *   文本里 —— 原实现会把 URL 当本地路径 stat,整条回复随之失败;
 * - 单个附件失败(来源被守卫拒绝 / 超限 / 平台报错)不连坐:正文照发,并在正文里
 *   如实说明有附件没发出去,不再静默丢掉。
 */
export async function sendWeixinOutbound(
  client: ILinkClient,
  delivery: WeixinDeliveryInfo,
  text: string,
  media: OutboundMediaRef[] = [],
): Promise<void> {
  const { cleanedText, media: fromMarkers } = parseOutboundMediaMarkers(text || '', {
    allowUrl: false,
  })
  const failures: string[] = []
  for (const m of [...media, ...fromMarkers]) {
    const src = (m.source || '').trim()
    if (!src) continue
    try {
      if (isHttpUrl(src)) throw new Error('微信不支持直接发送链接形式的附件')
      if (m.kind === 'image') {
        await sendImageMessage(client, delivery.toUserId, src, delivery.contextToken)
      } else {
        const name = m.fileName || path.basename(src.split('?')[0] || src) || 'file.bin'
        await sendFileMessage(client, delivery.toUserId, src, name, delivery.contextToken)
      }
    } catch (err) {
      log('warn', 'weixin', `outbound media skipped: ${errText(err)}`)
      failures.push(describeMediaFailure(err))
    }
  }
  const outgoing = appendMediaFailureNote(cleanedText.trim(), failures)
  if (outgoing) {
    await client.sendText(delivery.toUserId, outgoing, delivery.contextToken)
  }
}
