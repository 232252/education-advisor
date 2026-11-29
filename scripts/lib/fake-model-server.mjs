// =============================================================
// scripts/lib/fake-model-server.mjs
//
// 本地假的流式模型服务:OpenAI 兼容的 POST /v1/chat/completions,SSE 分片。
// 给「在打包产物上跑一轮真实 agent 循环」的启动门禁用 —— 不联网、不耗 token、回复可控。
//
//   const fake = await startFakeModel({
//     respond: (request, index) => ({ text: '回复' }),        // 第 index 条请求回什么
//   })
//   fake.baseURL     // http://127.0.0.1:<port>/v1 —— 写进 dsh 路由的 baseURL
//   fake.requests    // [{ url, method, body }]               —— 运行时实际发来的请求
//   await fake.close()
//
// respond 的返回:
//   { text }                                流式回一段文本,finish_reason = stop
//   { toolCall: { id, name, arguments } }   回一次工具调用,finish_reason = tool_calls
// 不给 respond 时一律回 { text: 'ok' };respond 抛错 → 这条请求回 500,错误记进 fake.errors。
//
// 只监听 127.0.0.1。请求体按 JSON 解析后原样记下(body 解析不了时记原始文本)。
// 分片写法照 OpenAI 的 chat.completion.chunk:先一条 role 片,正文拆成几条 content 片,
// 最后一条带 finish_reason 与 usage,以 data: [DONE] 收尾 —— 与 @earendil-works/pi-ai 的
// openai-completions 解析逻辑对得上(它要求 finish_reason,没有就报 Stream ended without finish_reason)。
// =============================================================

import { createServer } from 'node:http'

const MODEL = 'ea-gate-model'
/** 文本片的长度:拆开写才看得出是流式(运行时要把多条 delta 拼成一句)。 */
const PIECE = 6

function chunk(delta, finish, usage) {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-ea-gate',
    object: 'chat.completion.chunk',
    created: 0,
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage ? { usage } : {}),
  })}\n\n`
}

const USAGE_TEXT = { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 }
const USAGE_TOOL = { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 }

/** 把一条回复写成 SSE 分片。导出只为单测;门禁用 startFakeModel。 */
export function replyChunks(reply) {
  const out = []
  if (reply.toolCall) {
    const call = reply.toolCall
    out.push(
      chunk(
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            { index: 0, id: call.id ?? 'call_ea_gate', type: 'function', function: { name: call.name, arguments: '' } },
          ],
        },
        null,
      ),
    )
    out.push(
      chunk(
        { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(call.arguments ?? {}) } }] },
        null,
      ),
    )
    out.push(chunk({}, 'tool_calls', USAGE_TOOL))
    return out
  }
  const text = reply.text ?? 'ok'
  out.push(chunk({ role: 'assistant', content: '' }, null))
  for (const piece of text.match(new RegExp(`.{1,${PIECE}}`, 'gu')) ?? []) {
    out.push(chunk({ content: piece }, null))
  }
  out.push(chunk({}, 'stop', USAGE_TEXT))
  return out
}

/**
 * 起一个假的模型服务。
 * @param {{ respond?: (request: { url: string, method: string, body: any }, index: number) => { text?: string, toolCall?: { id?: string, name: string, arguments?: unknown } } | undefined }} [opts]
 */
export function startFakeModel(opts = {}) {
  const respond = opts.respond ?? (() => ({ text: 'ok' }))
  const requests = []
  const errors = []
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (piece) => {
      raw += piece
    })
    req.on('end', () => {
      let body = raw
      try {
        body = JSON.parse(raw)
      } catch {
        /* 不是 JSON 就记原文 */
      }
      const request = { url: req.url, method: req.method, body }
      const index = requests.push(request)
      let reply
      try {
        reply = respond(request, index) ?? { text: 'ok' }
      } catch (err) {
        errors.push(String(err instanceof Error ? err.message : err))
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: errors[errors.length - 1] } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      for (const piece of replyChunks(reply)) res.write(piece)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise((resolveReady, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolveReady({
        port,
        baseURL: `http://127.0.0.1:${port}/v1`,
        requests,
        errors,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections()
            server.close(() => done())
          }),
      })
    })
  })
}

/**
 * 请求里模型看得见的第一个技能名(<available_skills> 列表的第一项)。
 * 假模型用它来「点一个真技能」:技能名不写死,随包带了哪些技能就点第一个。
 */
export function firstListedSkill(request) {
  const text = JSON.stringify(request?.body ?? '')
  const match = /<available_skills>[\s\S]*?-\s*`([^`]+)`/.exec(text)
  return match ? match[1] : undefined
}
