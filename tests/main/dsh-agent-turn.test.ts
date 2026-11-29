// =============================================================
// batch 225 — 启动门禁第四步的零件:本地假的流式模型服务 + agent 循环结果的判定
//
// 门禁本体在 tests/main/dsh-dist-boot.test.ts(默认跳过,要给产物目录)。这里盖住它用到的两个纯件:
//   - scripts/lib/fake-model-server.mjs:OpenAI 兼容的 SSE 假服务 —— 运行时发来的请求原样记下,
//     回复可控(文本 / 工具调用);
//   - scripts/lib/dsh-agent-turn-driver.cjs 的 summarizeTurn / judgeTurn:一轮会话事件收成几样
//     要断言的东西,再判定「像不像教师对话在产物上正常走完了一轮」。
// 判定逻辑必须单测钉住:门禁在没人注意时变成永远绿,比没有门禁更糟(batch222 同样的教训)。
// =============================================================

import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import {
  firstListedSkill,
  replyChunks,
  startFakeModel,
} from '../../scripts/lib/fake-model-server.mjs'

const require = createRequire(import.meta.url)
const { GATE, judgeTurn, summarizeTurn } = require('../../scripts/lib/dsh-agent-turn-driver.cjs') as {
  GATE: { provider: string; model: string; keyEnv: string }
  judgeTurn: (result: unknown, expect?: { finalText?: string; toolCall?: { name: string } }) => string[]
  summarizeTurn: (events: unknown[]) => Record<string, unknown>
}

type Fake = Awaited<ReturnType<typeof startFakeModel>>
const open: Fake[] = []
afterEach(async () => {
  for (const fake of open.splice(0)) await fake.close()
})

/** 把 SSE 响应读成 data: 行里的对象(跳过 [DONE]) */
async function readSse(res: Response): Promise<Record<string, unknown>[]> {
  const text = await res.text()
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>)
}

const post = (port: number, body: unknown) =>
  fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('fake model server', () => {
  it('文本回复是 SSE 分片:role 片 + 若干 content 片 + 带 finish_reason 与 usage 的收尾片', () => {
    const chunks = replyChunks({ text: '你好,老师!这是第二句。' }).map((line) => JSON.parse(line.slice(6)))
    expect(chunks[0]?.choices).toMatchObject([{ delta: { role: 'assistant', content: '' }, finish_reason: null }])
    const text = chunks
      .map((c) => (c.choices as { delta: { content?: string } }[])[0]?.delta.content ?? '')
      .join('')
    expect(text).toBe('你好,老师!这是第二句。')
    expect(chunks.at(-1)).toMatchObject({
      choices: [{ delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 },
    })
    // 正文拆成不止一片:运行时要自己把多条 delta 拼起来
    expect(chunks.filter((c) => (c.choices as { delta: { content?: string } }[])[0]?.delta.content)).toHaveLength(2)
  })

  it('工具调用回复:先报名字、再给参数,finish_reason 是 tool_calls', () => {
    const chunks = replyChunks({ toolCall: { name: 'skill', arguments: { name: 'office' } } }).map((line) =>
      JSON.parse(line.slice(6)),
    ) as { choices: { delta: { tool_calls?: { id?: string; function: { name?: string; arguments?: string } }[] } }[] }[]
    expect(chunks[0]?.choices[0]?.delta.tool_calls?.[0]).toMatchObject({ id: 'call_ea_gate', function: { name: 'skill', arguments: '' } })
    const args = chunks
      .map((c) => c.choices[0]?.delta.tool_calls?.[0]?.function.arguments ?? '')
      .join('')
    expect(JSON.parse(args)).toEqual({ name: 'office' })
    expect(chunks.at(-1)?.choices[0]).toMatchObject({ finish_reason: 'tool_calls' })
  })

  it('真的起一个 HTTP 服务:按请求次序回不同的东西,请求体原样记下;只听 127.0.0.1', async () => {
    const fake = await startFakeModel({
      respond: (request, index) => {
        if (request.body?.model !== GATE.model) throw new Error(`unexpected model ${request.body?.model}`)
        return index === 1 ? { toolCall: { name: 'skill', arguments: { name: 'office' } } } : { text: '第二句' }
      },
    })
    open.push(fake)
    expect(fake.baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)

    const first = await post(fake.port, { model: GATE.model, messages: [{ role: 'user', content: 'a' }] })
    expect(first.headers.get('content-type')).toContain('text/event-stream')
    expect((await readSse(first)).at(-1)).toMatchObject({ choices: [{ finish_reason: 'tool_calls' }] })
    const second = await post(fake.port, { model: GATE.model, messages: [{ role: 'user', content: 'b' }] })
    const pieces = await readSse(second)
    expect(pieces.map((p) => (p.choices as { delta: { content?: string } }[])[0]?.delta.content ?? '').join('')).toBe('第二句')

    expect(fake.requests.map((r) => r.url)).toEqual(['/v1/chat/completions', '/v1/chat/completions'])
    expect(fake.requests[1]?.body).toEqual({ model: GATE.model, messages: [{ role: 'user', content: 'b' }] })
    expect(fake.errors).toEqual([])

    // respond 抛错:这条请求回 500,错误记下来,服务不死
    const broken = await post(fake.port, { model: 'something-else' })
    expect(broken.status).toBe(500)
    expect(fake.errors).toHaveLength(1)
    expect((await post(fake.port, { model: GATE.model })).status).toBe(200)
    expect(fake.requests).toHaveLength(4)
  })

  it('不给 respond 时一律回 ok', async () => {
    const fake = await startFakeModel()
    open.push(fake)
    const pieces = await readSse(await post(fake.port, {}))
    expect(pieces.map((p) => (p.choices as { delta: { content?: string } }[])[0]?.delta.content ?? '').join('')).toBe('ok')
  })

  it('firstListedSkill:取 <available_skills> 里第一项的名字;列表是 Markdown 列表(- `名字`: 说明)', () => {
    const request = {
      body: {
        messages: [
          { role: 'user', content: 'x\n<available_skills>\n- `autoglm-browser-agent`: 浏览器\n- `office`: 文档\n</available_skills>' },
        ],
      },
    }
    expect(firstListedSkill(request)).toBe('autoglm-browser-agent')
    expect(firstListedSkill({ body: { messages: [{ role: 'user', content: '没有列表' }] } })).toBeUndefined()
    expect(firstListedSkill(undefined)).toBeUndefined()
  })
})

describe('summarizeTurn / judgeTurn', () => {
  const assistantText = (text: string, input = 20, output = 12) => ({
    type: 'assistant/message',
    data: { message: { role: 'assistant', content: [{ type: 'text', text }] }, usage: { inputTokens: input, outputTokens: output } },
  })
  const textTurn = () => [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    {
      type: 'request/header',
      data: { header: { config: { provider: 'ea-gate-fake', model: 'ea-gate-model' }, tools: [{ name: 'skill' }] } },
    },
    assistantText('你好,老师!'),
    { type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const toolTurn = () => [
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'request/header', data: { header: { tools: [{ name: 'skill' }] } } },
    {
      type: 'assistant/message',
      data: {
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call_1', name: 'skill', arguments: { name: 'office' } }] },
        usage: { inputTokens: 30, outputTokens: 8 },
      },
    },
    { type: 'tool/call', data: { callId: 'call_1', name: 'skill', arguments: '{"name":"office"}' } },
    {
      type: 'tool/result',
      data: { message: { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: '<skill_content>' }] } },
    },
    { type: 'step/start', data: { turn: 1, step: 2 } },
    assistantText('这是结论'),
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]

  it('把事件收成:文字、工具调用与结果、用量、步数、模型看得见的工具、收尾原因', () => {
    const summary = summarizeTurn(toolTurn())
    expect(summary.texts).toEqual(['', '这是结论'])
    expect(summary.toolCalls.map((c: { name: string; source: string }) => `${c.source}:${c.name}`)).toEqual([
      'assistant/message:skill',
      'tool/call:skill',
    ])
    expect(summary.toolResults).toEqual([{ callId: 'call_1', text: '<skill_content>', isError: false }])
    expect(summary.usage).toEqual({ input: 50, output: 20 })
    expect(summary.steps).toBe(2)
    expect(summary.toolsOffered).toEqual(['skill'])
    expect(summary.end).toEqual({ kind: 'completed', error: '' })
    expect(summary.types.at(-1)).toBe('turn/end')
    // 不是事件的东西直接跳过,不抛
    expect(summarizeTurn([null, {}, { type: 42 }]).types).toEqual([])
  })

  it('一轮纯文本的正常对话:通过', () => {
    const result = { ...summarizeTurn(textTurn()), error: null }
    expect(judgeTurn(result, { finalText: '你好,老师!' })).toEqual([])
  })

  it('带工具调用的一轮:通过', () => {
    const result = { ...summarizeTurn(toolTurn()), error: null }
    expect(judgeTurn(result, { finalText: '这是结论', toolCall: { name: 'skill' } })).toEqual([])
  })

  it('每一种「不对」都点得出名:报错 / 没收尾 / 收尾是 error / 最后一句不对 / 没说话 / 用量为零 / 没起步', () => {
    const base = { ...summarizeTurn(textTurn()), error: null }
    expect(judgeTurn({ ...base, error: 'spawn ENOENT' })).toEqual(['子进程报错:spawn ENOENT'])
    expect(judgeTurn({ ...base, end: null })).toEqual(['没有收到 turn/end(这一轮没有收尾)'])
    expect(
      judgeTurn({ ...base, end: { kind: 'error', error: 'Request timed out.' } }),
    ).toEqual(['turn/end 是 error:Request timed out.'])
    expect(judgeTurn(base, { finalText: '别的话' })).toEqual([
      '最后一段助手文字不对:期望 "别的话",实际 "你好,老师!"',
    ])
    expect(judgeTurn({ ...base, texts: ['', ''] }, { finalText: '' })).toEqual(['助手一个字都没说'])
    expect(judgeTurn({ ...base, usage: { input: 20, output: 0 } })).toEqual([
      '用量不对:input=20 output=0(假服务回的是 20 / 12 或 30 / 8)',
    ])
    expect(judgeTurn({ ...base, steps: 0 })).toEqual(['没有 step/start(agent 循环没有起步)'])
  })

  it('工具那一轮:没点工具 / 工具没执行 / 执行结果是错误 / 结果是空的,各自点名', () => {
    const tool = { ...summarizeTurn(toolTurn()), error: null }
    const want = { finalText: '这是结论', toolCall: { name: 'skill' } }
    // 纯文本的一轮按工具那轮的期望去判:三处都不对,一起点名
    expect(judgeTurn({ ...summarizeTurn(textTurn()), error: null }, want)).toEqual([
      '最后一段助手文字不对:期望 "这是结论",实际 "你好,老师!"',
      '模型点了 skill,运行时没有发出对应的 tool/call',
      'skill 没有工具结果(工具没有执行)',
    ])
    expect(judgeTurn({ ...tool, toolResults: [] }, want)).toEqual(['skill 没有工具结果(工具没有执行)'])
    expect(
      judgeTurn({ ...tool, toolResults: [{ callId: 'call_1', text: 'skill not found', isError: true }] }, want),
    ).toEqual(['skill 的执行结果是错误:skill not found'])
    expect(judgeTurn({ ...tool, toolResults: [{ callId: 'call_1', text: '', isError: false }] }, want)).toEqual([
      'skill 的执行结果是空的',
    ])
    // 结果要按 callId 对上这次调用:别的调用的结果不算
    expect(
      judgeTurn({ ...tool, toolResults: [{ callId: 'call_other', text: 'x', isError: false }] }, want),
    ).toEqual(['skill 没有工具结果(工具没有执行)'])
  })
})
