// =============================================================
// adapters/feishu/outbound — 文本 + 图片/文件出站(QwenPaw send_image/send_file 对齐)
// 上传走 Open API multipart;发送走 im.message.reply / im.message.create。
// =============================================================

import path from 'node:path'
import type * as lark from '@larksuiteoapi/node-sdk'
import type { OutboundMediaRef } from '@shared/types'
import { errText } from '../../../../utils/err-text'
import { log } from '../../../../utils/logger'
import {
  appendMediaFailureNote,
  describeMediaFailure,
  loadOutboundBytes,
  parseOutboundMediaMarkers,
} from '../_shared/outbound-media'
import { FEISHU_FILE_MAX_BYTES } from './constants'
import { getFeishuBase } from './http-instance'
import { sendReply } from './reply'

// batch198: 标记解析收敛到 _shared/outbound-media(四渠道各写一份的重复实现);
// 保留原名 re-export,既有 import 与测试零改动。
export { parseOutboundMediaMarkers as parseFeishuOutboundMediaMarkers } from '../_shared/outbound-media'

function guessFileType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase().replace(/^\./, '')
  if (ext === 'pdf') return 'pdf'
  if (ext === 'doc' || ext === 'docx') return 'doc'
  if (ext === 'xls' || ext === 'xlsx') return 'xls'
  if (ext === 'ppt' || ext === 'pptx') return 'ppt'
  if (ext === 'ogg' || ext === 'opus') return 'opus'
  if (ext === 'mp4') return 'mp4'
  return 'stream'
}

type UploadResult = {
  code?: number
  msg?: string
  data?: { image_key?: string; file_key?: string }
}

async function uploadMultipart(
  endpoint: 'images' | 'files',
  token: string,
  form: FormData,
  keyName: 'image_key' | 'file_key',
): Promise<string> {
  let res: Response
  try {
    res = await fetch(`${getFeishuBase()}/open-apis/im/v1/${endpoint}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    })
  } catch (err) {
    throw new Error(`附件上传失败: ${errText(err)}`)
  }
  let json: UploadResult
  try {
    json = (await res.json()) as UploadResult
  } catch {
    throw new Error(`附件上传失败: HTTP ${res.status}`)
  }
  const key = json?.data?.[keyName]
  if (json?.code !== 0 || !key) {
    throw new Error(
      `附件上传失败(code=${json?.code ?? res.status}${json?.msg ? ` ${json.msg}` : ''})`,
    )
  }
  return key
}

async function uploadImage(token: string, bytes: Buffer, fileName: string): Promise<string> {
  const form = new FormData()
  form.append('image_type', 'message')
  form.append('image', new Blob([new Uint8Array(bytes)]), fileName || 'image.png')
  return uploadMultipart('images', token, form, 'image_key')
}

async function uploadFile(token: string, bytes: Buffer, fileName: string): Promise<string> {
  const form = new FormData()
  form.append('file_type', guessFileType(fileName))
  form.append('file_name', fileName || 'file.bin')
  form.append('file', new Blob([new Uint8Array(bytes)]), fileName || 'file.bin')
  return uploadMultipart('files', token, form, 'file_key')
}

type MediaSender = (msgType: 'image' | 'file', content: Record<string, unknown>) => Promise<void>

/**
 * 逐个「读来源 → 上传 → 发送」。单个附件失败不连坐:记下原因,其余照发。
 * batch198:来源经 loadOutboundBytes 守卫(本地路径同文件读取工具口径、URL 仅公网),
 * 且先 stat/看声明长度再读字节(原实现整文件读进内存后才判上限)。
 */
async function sendMediaItems(
  items: readonly OutboundMediaRef[],
  token: string | null,
  send: MediaSender,
): Promise<string[]> {
  const failures: string[] = []
  for (const m of items) {
    try {
      if (!token) throw new Error('缺少访问令牌,无法上传附件')
      const loaded = await loadOutboundBytes({
        source: m.source || '',
        maxBytes: FEISHU_FILE_MAX_BYTES,
      })
      const name = m.fileName || loaded.fileName
      if (m.kind === 'image') {
        const key = await uploadImage(token, loaded.bytes, name)
        await send('image', { image_key: key })
      } else {
        const key = await uploadFile(token, loaded.bytes, name)
        await send('file', { file_key: key })
      }
    } catch (err) {
      log('warn', 'feishu-bot', `outbound media skipped: ${errText(err)}`)
      failures.push(describeMediaFailure(err))
    }
  }
  return failures
}

/**
 * 回复路径出站:先媒体后文本(与微信/QQ / QwenPaw Feishu 一致)。
 * 失败的附件在正文里如实说明(不再静默跳过)。
 */
export async function sendFeishuOutboundReply(opts: {
  sdkClient: lark.Client | null
  getAccessToken: () => Promise<string | null>
  messageId: string
  text: string
  media?: OutboundMediaRef[]
}): Promise<void> {
  const { cleanedText, media: fromMarkers } = parseOutboundMediaMarkers(opts.text || '')
  const all = [...(opts.media ?? []), ...fromMarkers]
  let failures: string[] = []
  if (all.length) {
    const token = await opts.getAccessToken()
    const reply: MediaSender = async (msgType, content) => {
      const client = opts.sdkClient
      if (!client) throw new Error('飞书未连接,无法发送附件')
      const res = (await client.im.message.reply({
        data: { msg_type: msgType, content: JSON.stringify(content) },
        path: { message_id: opts.messageId },
      })) as { code?: number; msg?: string }
      if (typeof res?.code === 'number' && res.code !== 0) {
        throw new Error(`飞书附件消息被拒(code=${res.code}${res.msg ? ` ${res.msg}` : ''})`)
      }
    }
    failures = await sendMediaItems(all, token, reply)
  }
  const text = appendMediaFailureNote(cleanedText.trim(), failures)
  if (text) await sendReply(opts.sdkClient, opts.messageId, text)
}

/** 主动推送:chat_id 创建消息 + 可选媒体;失败的附件在正文里如实说明 */
export async function sendFeishuOutboundPush(opts: {
  sdkClient: lark.Client
  getAccessToken: () => Promise<string | null>
  chatId: string
  text: string
  media?: OutboundMediaRef[]
}): Promise<{ messageId?: string }> {
  const { cleanedText, media: fromMarkers } = parseOutboundMediaMarkers(opts.text || '')
  const all = [...(opts.media ?? []), ...fromMarkers]
  const create = async (msgType: string, content: Record<string, unknown>) => {
    const res = (await opts.sdkClient.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: opts.chatId,
        msg_type: msgType,
        content: JSON.stringify(content),
      },
    })) as { code?: number; msg?: string; data?: { message_id?: string } }
    if (typeof res.code === 'number' && res.code !== 0) {
      throw new Error(`飞书推送媒体失败(code=${res.code}): ${res.msg ?? ''}`)
    }
    return res.data?.message_id
  }

  let lastId: string | undefined
  let failures: string[] = []
  if (all.length) {
    const token = await opts.getAccessToken()
    failures = await sendMediaItems(all, token, async (msgType, content) => {
      lastId = (await create(msgType, content)) ?? lastId
    })
  }
  const text = appendMediaFailureNote(cleanedText.trim(), failures)
  if (text) {
    const res = (await opts.sdkClient.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: opts.chatId,
        msg_type: 'text',
        content: JSON.stringify({ text }),
      },
    })) as { code?: number; msg?: string; data?: { message_id?: string } }
    if (typeof res.code === 'number' && res.code !== 0) {
      throw new Error(`飞书推送失败(code=${res.code}): ${res.msg ?? ''}`)
    }
    lastId = res.data?.message_id ?? lastId
  }
  return { messageId: lastId }
}
