// =============================================================
// 测试临时目录泄漏报告(batch208):逐个运行测试文件,对比系统临时目录前后多出来的目录。
//
// 为什么逐个跑:静态看「有没有 rm 调用」不准 —— 有的文件有删除调用却只删了一部分,
// 有的在失败路径上才漏;只有真跑一遍、数一数多出来几个目录才算数。
// 一个文件一次运行只归因它自己,所以串行(并行时说不清新目录是谁建的)。
//
// 为什么按前缀归因:系统临时目录是全机器共用的 —— 别的程序(IDE、浏览器、另一个项目的
// 测试)同时在里面建目录,「跑之前 / 跑之后的差集」会把它们算到测试头上(本机实测:
// 另一个项目的测试每秒建 3 个目录)。所以只数「名字以该文件传给 mkdtemp 的前缀开头」的;
// 前缀认不出(传的是变量)的文件退回数全部新目录,并在报告里标明。
//
// 契约:
//   - allowlistedTestFiles(gateSource):从门禁测试源码里读出 NOT_YET_MIGRATED 名单
//     (名单只写在门禁里一处,这里不另抄一份);
//   - tempPrefixes(source):一个测试文件传给 mkdtemp 的前缀集合;认不出 → null;
//   - measureLeaks({ files, run, listDirs, filter, readSource }):每个文件跑之前、之后
//     各列一次目录,差集里属于它前缀的就是它留下的;run 抛错不中断报告,记在 status 里;
//   - formatLeakReport(result):给人读的报告,留下目录的文件按数量降序。
// =============================================================

import { stripComments } from './test-temp-hygiene.mjs'

const LIST_START = 'NOT_YET_MIGRATED = new Set(['
const CALL = /mkdtemp(?:Sync)?\(/g
/** 实参里常见的路径工具名,不是前缀常量 */
const PATH_HELPERS = new Set(['join', 'resolve', 'sep', 'tmpdir', 'os', 'path', 'String', 'raw', 'format'])

/** 门禁测试源码 → 尚未迁移到 temp-dir 助手的测试文件(正斜杠相对路径)。 */
export function allowlistedTestFiles(gateSource) {
  const start = gateSource.indexOf(LIST_START)
  if (start < 0) throw new Error(`门禁测试里找不到「${LIST_START}」:名单的写法变了,请同步本脚本`)
  const body = gateSource.slice(start + LIST_START.length)
  const end = body.indexOf('])')
  if (end < 0) throw new Error('门禁测试里的 NOT_YET_MIGRATED 名单没有收尾的 ])')
  // 名单里可以写注释;注释里带引号的词不算文件
  const entries = body.slice(0, end).split('\n').filter((line) => !line.trim().startsWith('//'))
  return [...entries.join('\n').matchAll(/'([^']+)'|"([^"]+)"/g)].map((match) => match[1] ?? match[2])
}

/** source[openIndex] 是调用实参的开始;取到配对的右括号为止,跳过字符串与嵌套括号。 */
function argumentText(source, openIndex) {
  let depth = 1
  let quote = null
  let text = ''
  for (let i = openIndex; i < source.length && depth > 0; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') {
        text += ch + (source[i + 1] ?? '')
        i += 1
        continue
      }
      if (ch === quote) quote = null
      text += ch
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) break
    }
    text += ch
  }
  return text
}

/** 实参里只有标识符时,到同文件里找 `const 名字 = '字面量'` */
function constPrefix(source, argument) {
  for (const name of argument.match(/[A-Za-z_$][\w$]*/g) ?? []) {
    if (PATH_HELPERS.has(name)) continue
    const declared = source.match(new RegExp(`\\bconst\\s+${name}\\s*=\\s*(['"\`])([^\`'"]*)\\1`))
    if (declared) return declared[2].split('${')[0]
  }
  return null
}

/**
 * 一个测试文件传给 mkdtemp 的前缀集合(例如 Set { 'ea-img-', 'eaa-zip-' })。
 * 模板字符串只取第一个 ${ 之前的部分;实参里有多个字面量时取最后一个(join 的最后一段才是前缀)。
 * 任一调用的前缀认不出(传的是变量,且同文件里没有对应的 const 字面量)→ null。
 */
export function tempPrefixes(source) {
  // 只看注释之外的调用:注释里提到它不算(与门禁同一口径)
  const code = stripComments(source)
  const prefixes = new Set()
  for (const call of code.matchAll(CALL)) {
    const argument = argumentText(code, call.index + call[0].length)
    const literals = [...argument.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map(
      (match) => (match[1] ?? match[2] ?? match[3]).split('${')[0],
    )
    const prefix = literals.length > 0 ? literals[literals.length - 1] : constPrefix(code, argument)
    if (!prefix) return null
    prefixes.add(prefix)
  }
  return prefixes.size === 0 ? null : prefixes
}

function describeFailure(error) {
  if (error?.signal) return `signal ${error.signal}`
  if (typeof error?.status === 'number') return `exit ${error.status}`
  return String(error?.code ?? error?.message ?? error)
}

/**
 * 逐个运行 files,返回每个文件在 listDirs() 里留下多少条目。
 * run(file) 同步运行一个测试文件(非零退出就抛错);listDirs() 列出被观察目录的全部条目名;
 * readSource(file) 给出测试源码,用来取建目录用的前缀(不给则数全部新目录)。
 */
export function measureLeaks({ files, run, listDirs, filter = [], readSource = null }) {
  const selected = filter.length === 0 ? files : files.filter((file) => filter.some((part) => file.includes(part)))
  const rows = []
  for (const file of selected) {
    const prefixes = readSource ? tempPrefixes(readSource(file)) : null
    const before = new Set(listDirs())
    let status = 'ok'
    try {
      run(file)
    } catch (error) {
      status = describeFailure(error)
    }
    const fresh = listDirs().filter((name) => !before.has(name))
    const added = prefixes ? fresh.filter((name) => [...prefixes].some((prefix) => name.startsWith(prefix))) : fresh
    rows.push({ file, status, prefixes, added })
  }
  const leaking = rows.filter((row) => row.added.length > 0).sort((a, b) => b.added.length - a.added.length)
  return {
    rows,
    leaking,
    added: rows.reduce((count, row) => count + row.added.length, 0),
    failed: rows.filter((row) => row.status !== 'ok'),
    unscoped: rows.filter((row) => row.prefixes === null),
  }
}

/** mkdtemp 的随机后缀是最后一段(不含分隔符),去掉它就是建目录时写的前缀。 */
const prefixOf = (name) => name.replace(/[^-]*$/, '')

export function formatLeakReport(result) {
  const lines = result.rows.map((row) => {
    const scope = row.prefixes === null ? '  [认不出前缀:数的是全部新目录]' : ''
    return `${String(row.added.length).padStart(5)}  ${row.status.padEnd(12)}${row.file}${scope}`
  })
  lines.push('')
  lines.push(
    `共跑 ${result.rows.length} 个文件;留下目录的 ${result.leaking.length} 个;多出目录合计 ${result.added}`,
  )
  if (result.leaking.length > 0) {
    lines.push('', '--- 留下目录的文件(按数量降序;括号里是实际留下的前缀)')
    for (const row of result.leaking) {
      const prefixes = [...new Set(row.added.map(prefixOf))]
      const shown = prefixes.slice(0, 4).join(', ')
      lines.push(`${String(row.added.length).padStart(5)}  ${row.file}  (${shown}${prefixes.length > 4 ? ' …' : ''})`)
    }
  }
  if (result.unscoped?.length > 0) {
    lines.push('', '--- 认不出前缀的文件(传给 mkdtemp 的是变量;数字可能含别的程序建的目录)')
    for (const row of result.unscoped) lines.push(`${row.status.padEnd(12)}${row.file}`)
  }
  if (result.failed.length > 0) {
    lines.push('', '--- 没跑完的文件(超时 / 非零退出;它们留下的数量不可信)')
    for (const row of result.failed) lines.push(`${row.status.padEnd(12)}${row.file}`)
  }
  return lines.join('\n')
}
