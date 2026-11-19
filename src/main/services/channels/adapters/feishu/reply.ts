// =============================================================
// adapters/feishu/reply — 按消息 ID 回复飞书消息
// (M3 从 feishu-bot/reply.ts 搬入,不变;原文件改为 re-export 壳)
// H2: 检查飞书业务返回码(缺权限/限流/消息过期等失败会 resolve code!==0)
// 阶段 0: 限流(230020/99991400)或网络异常时有限重试一次 —
// ack 已发且 message_id 已去重,回复失败不重试就永久丢了。
// =============================================================

import type * as lark from '@larksuiteoapi/node-sdk'
import { errText } from '../../../../utils/err-text'
import { log } from '../../../../utils/logger'
import { REPLY_CHAR_LIMIT } from './constants'

/** 限流重试等待(ms),参考响应头 x-ogw-ratelimit-reset 的常见量级取保守值 */
const RETRY_DELAY_MS = 800

/** 可重试的飞书业务码(230020 卡片更新限流 / 99991400 通用限流) */
const RETRYABLE_CODES = new Set([230020, 99991400])

/** 按消息 ID 回复(用户在飞书看到的是对话流式回复) */
export async function sendReply(
  sdkClient: lark.Client | null,
  messageId: string,
  text: string,
): Promise<void> {
  if (!sdkClient) {
    log('warn', 'feishu-bot', 'sdkClient missing, cannot reply')
    return
  }
  // 防呆: 按码点截断而非 UTF-16 单元 — slice 恰劈开 emoji 代理对时
  // 产生 lone surrogate,JSON 转义后飞书拒收/乱码。
  // batch128: 判长同按码点 — 原 text.length(UTF-16 单元)>4000 触发,
  // 2001 个 emoji(4002 单元、2001 码点)全量保留却误报"已截断"。
  const codePoints = [...text]
  const truncated =
    codePoints.length > REPLY_CHAR_LIMIT
      ? `${codePoints.slice(0, REPLY_CHAR_LIMIT).join('')}\n…(已截断)`
      : text

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      // H2 修复: 检查飞书业务返回码 — 缺权限/限流/消息过期等失败会 resolve(code!==0)
      // 而非 throw,此前一律记为"reply sent",失败被静默吞掉
      const res = (await sdkClient.im.message.reply({
        data: {
          content: JSON.stringify({ text: truncated }),
          msg_type: 'text',
        },
        path: { message_id: messageId },
      })) as { code?: number; msg?: string }
      // batch123: 缺 code 不算成功 — SDK resolve {}/null(网关异常)原直接
      // 记 "reply sent",回复静默丢失。与 api.ts isBizOk(batch120)同口径。
      if (res?.code !== 0) {
        const code = res?.code
        if (attempt === 1 && typeof code === 'number' && RETRYABLE_CODES.has(code)) {
          log('warn', 'feishu-bot', `reply rate-limited (code=${code}), retry once`)
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
          continue
        }
        log(
          'error',
          'feishu-bot',
          `reply rejected by feishu: code=${code ?? 'missing'} msg=${res?.msg ?? ''}`,
        )
        return
      }
      log('info', 'feishu-bot', `reply sent (${truncated.length} chars)`)
      return
    } catch (err) {
      // 网络异常:重试一次后放弃
      if (attempt === 1) {
        log('warn', 'feishu-bot', `reply network error: ${errText(err)}, retry once`)
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
        continue
      }
      log('error', 'feishu-bot', `reply failed: ${errText(err)}`)
      return
    }
  }
}
