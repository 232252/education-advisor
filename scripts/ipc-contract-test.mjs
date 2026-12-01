// IPC 契约深度测试: 逐个调用 window.api 关键方法, 验证返回值与设计契约相符
//
// 两种模式:
//   node scripts/ipc-contract-test.mjs            运行时深度测试(需要已启动的 Electron + CDP 9222)
//   node scripts/ipc-contract-test.mjs --static   静态契约检查(纯文本解析, 不启动 Electron):
//     C = src/shared/ipc-channels.ts 导出的通道常量集合
//     H = src/main/ipc/** 中 ipcMain.handle(IPC.XXX 注册的集合
//     P = src/main/preload/api/*.ts 中 ipcRenderer.invoke(IPC.XXX 的集合
//     断言 P ⊆ H (每个 preload invoke 都有对应 handler), 输出差集报告, 失败 exit 1

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { ROOT, parseIpcChannelConstants, stripComments, walkFiles } from './lib/gate-utils.mjs'

// =============================================================
// --static 模式: 纯文本解析
// =============================================================

const parseChannelConstants = parseIpcChannelConstants

/** 递归收集目录下所有 .ts 文件(跳过 __tests__) */
const walkTsFiles = (dir) => walkFiles(dir, (f) => f.endsWith('.ts'), ['node_modules', '__tests__'])

/** H: src/main/ipc/** 中注册为 handler 的通道常量集合 */
function parseHandledChannels() {
  const dir = path.join(ROOT, 'src', 'main', 'ipc')
  const set = new Set()
  // 三种注册形态: 裸 ipcMain.handle(IPC.X / handleIpc(IPC.X(统一骨架) /
  // 已知注册工厂 registerCachedStatic( · registerPassThrough( 的 IPC.X 首参直传调用。
  // 新增注册工厂时把工厂名加进本正则,或在下方 EXTRA_HANDLED 登记。
  const re = /(?:ipcMain\.handle|handleIpc|registerCachedStatic|registerPassThrough)\(\s*IPC\.(IPC_[A-Z0-9_]+)/g
  for (const file of walkTsFiles(dir)) {
    const src = stripComments(fs.readFileSync(file, 'utf8'))
    let m
    while ((m = re.exec(src)) !== null) set.add(m[1])
  }
  // 间接注册补充: 首参经局部助手转传(如 agent-handlers 的 registerDocSetter(channel,...)),
  // 静态解析不可见,此处人工核对后登记。新增间接注册时同步维护此清单。
  for (const x of ['IPC_AGENT_SET_SOUL', 'IPC_AGENT_SET_RULES']) set.add(x)
  return set
}

/** P: src/main/preload/api/*.ts 中 ipcRenderer.invoke(IPC.XXX 的常量集合 */
function parsePreloadInvokes() {
  const dir = path.join(ROOT, 'src', 'main', 'preload', 'api')
  const set = new Set()
  const re = /(?:ipcRenderer\.invoke|ipcInvoke)\(\s*IPC\.(IPC_[A-Z0-9_]+)/g
  for (const file of walkTsFiles(dir)) {
    const src = stripComments(fs.readFileSync(file, 'utf8'))
    let m
    while ((m = re.exec(src)) !== null) set.add(m[1])
  }
  return set
}

/** 目录树内被 IPC.X 形式提及的通道常量集合(不限调用形态,布线存在性用) */
function parseMentionedChannels(dirs) {
  const set = new Set()
  const re = /IPC\.(IPC_[A-Z0-9_]+)/g
  for (const dir of dirs) {
    for (const file of walkTsFiles(path.join(ROOT, dir))) {
      const src = stripComments(fs.readFileSync(file, 'utf8'))
      let m
      while ((m = re.exec(src)) !== null) set.add(m[1])
    }
  }
  return set
}

/** A: 集中访问策略表覆盖的通道常量集合；未分类通道在运行时默认拒绝。 */
function parseAccessPolicyChannels() {
  const src = stripComments(
    fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc', 'access-policy.ts'), 'utf8'),
  )
  const set = new Set()
  const re = /^\s*\[?IPC\.(IPC_[A-Z0-9_]+)\]?:\s*'(public-read|business-write|host-admin|native-device)'/gm
  let m
  while ((m = re.exec(src)) !== null) set.add(m[1])
  return set
}

function runStatic() {
  const C = parseChannelConstants()
  const H = parseHandledChannels()
  const P = parsePreloadInvokes()
  const A = parseAccessPolicyChannels()
  console.log(
    `[ipc-contract:static] 通道常量 |C|=${C.size}, ipcMain.handle |H|=${H.size}, preload invoke |P|=${P.size}, access policy |A|=${A.size}`,
  )

  let failed = false

  // 全通道策略覆盖：新增共享常量漏分类必须红，策略表也不能引用不存在的通道。
  const unclassified = [...C].filter((x) => !A.has(x)).sort()
  const unknownPolicy = [...A].filter((x) => !C.has(x)).sort()
  if (unclassified.length > 0) {
    failed = true
    console.log(`✗ 未分类通道 (${unclassified.length})，远程默认拒绝；请更新 access-policy.ts:`)
    for (const x of unclassified) console.log(`  - ${x}`)
  }
  if (unknownPolicy.length > 0) {
    failed = true
    console.log(`✗ 访问策略引用未定义通道 (${unknownPolicy.length}):`)
    for (const x of unknownPolicy) console.log(`  - ${x}`)
  }
  if (unclassified.length === 0 && unknownPolicy.length === 0) {
    console.log('✓ 访问策略覆盖全部 IPC invoke/send/event 通道')
  }

  // 健全性: H/P 引用的常量必须存在于通道常量表 C
  const unknownInH = [...H].filter((x) => !C.has(x)).sort()
  const unknownInP = [...P].filter((x) => !C.has(x)).sort()
  if (unknownInH.length > 0) {
    failed = true
    console.log(`✗ ipcMain.handle 引用了未定义的通道常量 (${unknownInH.length}):`)
    for (const x of unknownInH) console.log(`  - ${x}`)
  }
  if (unknownInP.length > 0) {
    failed = true
    console.log(`✗ preload invoke 引用了未定义的通道常量 (${unknownInP.length}):`)
    for (const x of unknownInP) console.log(`  - ${x}`)
  }

  // 核心断言: P ⊆ H
  const missingHandlers = [...P].filter((x) => !H.has(x)).sort()
  if (missingHandlers.length > 0) {
    failed = true
    console.log(`✗ P⊆H 断言失败: ${missingHandlers.length} 个 preload invoke 缺少 ipcMain.handle:`)
    for (const x of missingHandlers) console.log(`  - ${x}`)
  } else {
    console.log('✓ P⊆H: 每个 preload invoke 都有对应的 ipcMain.handle')
  }

  // 信息性: 已注册但 preload 未 invoke 的通道(主→渲染推送等场景是合理的, 不判失败)
  const handledNotInvoked = [...H].filter((x) => !P.has(x)).sort()
  if (handledNotInvoked.length > 0) {
    console.log(`ℹ 已注册但 preload 未 invoke (${handledNotInvoked.length}): ${handledNotInvoked.join(', ')}`)
  }

  // 防呆: C−H 的事件推送类通道必须有真实布线 —— main 侧发送/注册 + preload 侧订阅
  // 都要出现该常量,防止死常量悄然堆积(agent:getHistory 死常量先例,R17 清除)。
  // 布线形态多样(service 广播助手、ipcRenderer.on 包装等),故用存在性提及而非调用正则。
  const eventChannels = [...C].filter((x) => !H.has(x)).sort()
  const mainMentions = parseMentionedChannels(['src/main/ipc', 'src/main/services'])
  const preloadMentions = parseMentionedChannels(['src/main/preload'])
  const unwired = eventChannels.filter((x) => !mainMentions.has(x) || !preloadMentions.has(x))
  if (unwired.length > 0) {
    failed = true
    console.log(`✗ 事件通道缺布线 (${unwired.length}): main/preload 侧都未出现该常量:`)
    for (const x of unwired) {
      const where = !mainMentions.has(x) ? '无 main 侧发送' : '无 preload 侧订阅'
      console.log(`  - ${x} (${where})`)
    }
  } else if (eventChannels.length > 0) {
    console.log(`✓ ${eventChannels.length} 个事件通道布线完整(main 发送 + preload 订阅)`)
  }

  if (failed) {
    console.log('[ipc-contract:static] FAIL')
    return 1
  }
  console.log('[ipc-contract:static] PASS')
  return 0
}

if (process.argv.includes('--static')) {
  process.exit(runStatic())
}

// =============================================================
// 运行时模式: 通过 CDP 逐个调用 window.api 方法
// =============================================================

const { connectCdp } = await import('./lib/cdp-client.mjs')
const { evl, close } = await connectCdp()

// 逐个 API 调用并结构化输出
const tests = [
  ['eaa.info', `api.eaa.info()`],
  ['eaa.stats', `api.eaa.stats()`],
  ['eaa.listStudents', `api.eaa.listStudents({})`],
  ['eaa.summary', `api.eaa.summary()`],
  ['eaa.codes', `api.eaa.codes()`],
  ['eaa.doctor', `api.eaa.doctor()`],
  ['agent.list', `api.agent.list()`],
  // agent.getHistory 已移除: 历史随 agent:get 响应内联返回,无独立通道
  // (IPC_AGENT_GET_HISTORY 常量与 preload 方法均已删,R17 运行时测试暴露)
  ['cron.list', `api.cron.list()`],
  ['settings.get', `api.settings.get()`],
  ['class.list', `api.class.list()`],
  ['academic.getConfig', `api.academic.getConfig()`],
  ['academic.listExams', `api.academic.listExams()`],
  ['skill.list', `api.skill.list()`],
  ['mcp.list', `api.mcp.list()`],
  ['privacy.status', `api.privacy.status()`],
  ['log.list', `api.log.list({})`],
  ['ollama.detect', `api.ollama.detect()`],
  ['feishu.botStatus', `api.feishu.botStatus()`],
  ['profile.get', `api.profile.get('test')`],
]

for (const [name, expr] of tests) {
  const start = Date.now()
  const r = await evl(`(async () => {
    try { return { ok: true, v: await (${expr}) } }
    catch (e) { return { ok: false, v: String(e && e.message || e).slice(0, 300) } }
  })()`)
  const ms = Date.now() - start
  if (!r || r.__error) { console.log(`✗ ${name}: EVAL ERROR ${r?.__error}`); continue }
  let summary
  try {
    const v = r.v
    if (r.ok === false) { console.log(`✗ ${name}: ${r.v}`); continue }
    if (Array.isArray(v)) summary = `array[${v.length}] ${JSON.stringify(v[0] ?? null).slice(0, 150)}`
    else if (v && typeof v === 'object') {
      const keys = Object.keys(v)
      summary = `object{${keys.join(',')}} ${JSON.stringify(v).slice(0, 180)}`
    } else summary = JSON.stringify(v).slice(0, 180)
    console.log(`✓ ${name} (${ms}ms): ${summary}`)
  } catch (e) { console.log(`✗ ${name}: ${e.message}`) }
}
close()
process.exit(0)
