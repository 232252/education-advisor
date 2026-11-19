// =============================================================
// feishu/messages — 发送文本消息(im/v1/messages)
// 从 feishu-service.ts 拆出(纯重构,行为不变)
// =============================================================

import { errText } from '../../utils/err-text'
import type { FeishuDomain } from './config'
import { feishuApiRequest } from './request'

interface MessageResponse {
  code: number
  msg: string
  data?: { message_id?: string }
}

/** 给 userOpenId 发文本消息 */
export async function sendTextMessage(
  appId: string,
  appSecret: string,
  userOpenId: string,
  text: string,
  domain: FeishuDomain,
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  try {
    const data = await feishuApiRequest<MessageResponse>({
      appId,
      appSecret,
      domain,
      path: '/im/v1/messages?receive_id_type=open_id',
      body: { receive_id: userOpenId, msg_type: 'text', content: JSON.stringify({ text }) },
    })
    // batch128: code=0 缺 message_id 不得假成功 — 网关异常返回无 data 时
    // 原仍 success:true,alerts/cron 记 push sent 但教师未收到
    // (bitable addBitableRecord batch126 同型)。
    const messageId = data.data?.message_id
    if (!messageId) {
      return { success: false, error: '飞书发送响应缺少 message_id,消息可能未送达,请重试' }
    }
    return { success: true, messageId }
  } catch (err) {
    return { success: false, error: errText(err) }
  }
}
