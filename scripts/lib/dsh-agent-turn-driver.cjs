// =============================================================
// scripts/lib/dsh-agent-turn-driver.cjs
//
// 在随包 Node 里跑的一段脚本:从解压后的运行时闭包动态 import dsh-sdk-client,完成 initialize
// 握手后发一次真实的 prompt,把这一轮的会话事件收齐,以一行 JSON 写到 stdout。
// 由启动门禁(tests/main/dsh-dist-boot.test.ts)当子进程拉起;模型指向
// scripts/lib/fake-model-server.mjs 在门禁进程里起的本地假服务 —— 不联网、不耗 token。
//
//   <node> dsh-agent-turn-driver.cjs <sdkEntry> <dshBin> <dshHome> <cwd> <sessionId> <prompt> [patch…]
//
// sessionId 每次给一个新的:会话落在 dshHome 里持久化,同名会话第二次 prompt 会报 already exists。
//
// 退出码: 0 跑完(成不成就看 stdout 里的 ok) / 1 用法错误或 SDK 拉不起来
// stdout: 一行 JSON(summarizeTurn 的结果 + error)
//
// 为什么是 CommonJS、为什么用 new Function 动态 import:SDK 是 ESM-only,随包 Node 直接 require 不了;
// 这与握手那一步的驱动脚本(tests/main/helpers/dsh-handshake-driver.ts)同一个写法、同一组护栏时限。
// 被测试 require 时(summarizeTurn / judgeTurn 的单测)不执行主流程。
// =============================================================

const { pathToFileURL } = require('node:url')

/** 门禁专用的路由与模型名;路由声明由门禁写成 --patch(生产的 writeProviderPatchFile)。 */
const GATE = Object.freeze({
  provider: 'ea-gate-fake',
  model: 'ea-gate-model',
  keyEnv: 'EA_GATE_FAKE_KEY',
})

/**
 * 门禁里 dsh-sdk-client 的护栏时限(batch235)。客户端的默认值是按空闲机器定的:握手 10 秒、请求 60 秒。
 * 本机 CPU 被别的应用占到约 98% 时,握手有时 3 秒、有时超过 10 秒 —— 门禁时红时绿。护栏不是被测行为,
 * 只防卡死:按「机器压满时多久」定。握手那一步的驱动脚本用的是同一组;门禁用例自己的超时才是硬停。
 */
const GATE_TIMEOUTS = Object.freeze({ initializeTimeoutMs: 120_000, requestTimeoutMs: 120_000 })

const textOf = (content) =>
  Array.isArray(content)
    ? content
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('')
    : ''

/**
 * 把一轮的会话事件收成门禁要断言的几样东西(纯函数,单测直接喂事件)。
 * @param {Array<{ type: string, data?: any }>} events session.event 的 params.event,按线上顺序
 */
function summarizeTurn(events) {
  const out = {
    types: [],
    texts: [],
    toolCalls: [],
    toolResults: [],
    usage: { input: 0, output: 0 },
    end: null,
    steps: 0,
    toolsOffered: [],
  }
  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue
    out.types.push(event.type)
    const data = event.data ?? {}
    switch (event.type) {
      case 'step/start':
        out.steps += 1
        break
      case 'request/header': {
        const tools = data.header?.tools
        if (Array.isArray(tools)) out.toolsOffered = tools.map((tool) => tool.name)
        break
      }
      case 'assistant/message': {
        const content = data.message?.content
        out.texts.push(textOf(content))
        for (const block of Array.isArray(content) ? content : []) {
          if (block && typeof block === 'object' && typeof block.name === 'string') {
            out.toolCalls.push({ callId: block.id ?? '', name: block.name, source: 'assistant/message' })
          }
        }
        out.usage.input += Number(data.usage?.inputTokens) || 0
        out.usage.output += Number(data.usage?.outputTokens) || 0
        break
      }
      case 'tool/call':
        out.toolCalls.push({ callId: data.callId ?? '', name: data.name, arguments: data.arguments, source: 'tool/call' })
        break
      case 'tool/result': {
        const message = data.message ?? {}
        out.toolResults.push({
          callId: message.toolCallId ?? message.source?.callId ?? '',
          text: textOf(message.content),
          isError: message.isError === true || data.isError === true,
        })
        break
      }
      case 'turn/end':
        out.end = { kind: data.reason?.kind ?? 'unknown', error: data.reason?.error?.message ?? '' }
        break
      default:
        break
    }
  }
  return out
}

/**
 * 门禁的判定(纯函数):这一轮像不像「教师对话在产物上正常走完了一轮」。
 * @param {ReturnType<typeof summarizeTurn> & { error?: string | null }} result
 * @param {{ finalText?: string, toolCall?: { name: string } }} [expect]
 * @returns {string[]} 问题清单;空数组即通过
 */
function judgeTurn(result, expect = {}) {
  const problems = []
  if (result.error) problems.push(`子进程报错:${result.error}`)
  if (!result.end) problems.push('没有收到 turn/end(这一轮没有收尾)')
  else if (result.end.kind !== 'completed') {
    problems.push(`turn/end 是 ${result.end.kind}:${result.end.error || '(没有错误信息)'}`)
  }
  const finalText = result.texts?.at(-1) ?? ''
  if (expect.finalText !== undefined && finalText !== expect.finalText) {
    problems.push(`最后一段助手文字不对:期望 ${JSON.stringify(expect.finalText)},实际 ${JSON.stringify(finalText)}`)
  }
  if (!result.texts?.some((text) => text.length > 0)) problems.push('助手一个字都没说')
  if (!(result.usage?.input > 0) || !(result.usage?.output > 0)) {
    problems.push(`用量不对:input=${result.usage?.input} output=${result.usage?.output}(假服务回的是 20 / 12 或 30 / 8)`)
  }
  if (result.steps < 1) problems.push('没有 step/start(agent 循环没有起步)')
  if (expect.toolCall) {
    const calls = (result.toolCalls ?? []).filter((call) => call.name === expect.toolCall.name)
    if (calls.length === 0) problems.push(`模型点了 ${expect.toolCall.name},运行时没有发出对应的 tool/call`)
    const results = (result.toolResults ?? []).filter((item) => calls.some((call) => call.callId && call.callId === item.callId))
    if (results.length === 0) problems.push(`${expect.toolCall.name} 没有工具结果(工具没有执行)`)
    for (const item of results) {
      if (item.isError) problems.push(`${expect.toolCall.name} 的执行结果是错误:${item.text.slice(0, 200)}`)
      else if (!item.text) problems.push(`${expect.toolCall.name} 的执行结果是空的`)
    }
  }
  return problems
}

/** 主流程:拉起子进程、握手、发一次 prompt、收齐事件。 */
async function run({ sdkEntry, dshBin, dshHome, cwd, sessionId, prompt, patches, timeoutMs = 120_000 }) {
  const dynamicImport = new Function('specifier', 'return import(specifier)')
  const mod = await dynamicImport(pathToFileURL(sdkEntry).href)
  const client = new mod.HarnessClient({ dshBin, dshHome, processCwd: cwd, patches, ...GATE_TIMEOUTS })
  const events = []
  let promptError = null
  try {
    await client.initialize({ cwd, provider: GATE.provider, model: GATE.model })
    const sub = client.subscribe((n) => n.params?.sessionId === sessionId)
    client
      .prompt(sessionId, [{ type: 'text', text: prompt }])
      .catch((err) => {
        promptError = String((err && err.stack) || err)
        sub.close()
      })
    const timer = setTimeout(() => sub.close(), timeoutMs)
    try {
      for (;;) {
        const notification = await sub.next()
        const event = notification.params?.event
        if (!event) continue
        events.push(event)
        if (event.type === 'turn/end') break
      }
    } catch (err) {
      if (!promptError) promptError = `等事件时中断:${String((err && err.message) || err)}`
    } finally {
      clearTimeout(timer)
      sub.close()
    }
  } finally {
    await client.close().catch(() => {})
  }
  return { ...summarizeTurn(events), error: promptError }
}

async function main() {
  const [sdkEntry, dshBin, dshHome, cwd, sessionId, prompt, ...patches] = process.argv.slice(2)
  if (!sdkEntry || !dshBin || !dshHome || !cwd || !sessionId || !prompt) {
    process.stderr.write(
      'usage: dsh-agent-turn-driver.cjs <sdkEntry> <dshBin> <dshHome> <cwd> <sessionId> <prompt> [patch…]\n',
    )
    process.exitCode = 1
    return
  }
  let result
  try {
    result = await run({ sdkEntry, dshBin, dshHome, cwd, sessionId, prompt, patches })
  } catch (err) {
    result = { ...summarizeTurn([]), error: String((err && err.stack) || err) }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

if (require.main === module) main()

module.exports = { GATE, GATE_TIMEOUTS, judgeTurn, summarizeTurn }
