// =============================================================
// 测试临时目录泄漏报告(batch208;batch212 改成私有 TEMP 口径)
//
// 回答「哪个测试文件往 os.tmpdir() 下写了东西没清理」。
// 口径:把一个测试文件单独跑在一个私有的临时目录里(TEMP / TMP / TMPDIR 都指过去),跑完
// 私有目录里剩下的条目就是它留下的 —— 不管它用的是 mkdtemp、「时间戳 + 随机数」拼的名字、
// 固定名字的目录,还是 electron 的 mock 把 userData 指到临时目录根,全都算得进来;别的程序
// 同时在系统临时目录里建目录也混不进来。batch208 的「按前缀归因」做不到这两点。
//
// 契约:
//   - allowlistedTestFiles(gateSource):门禁名单(还没迁到助手的文件),默认盘点范围;
//   - measureLeaks({ files, run, filter, jobs, onResult }):逐个运行,run(file) 返回 { added }
//     (私有目录里剩下的条目);run 抛错不中断报告;jobs > 1 时并行,结果仍按文件原序;
//   - formatLeakReport(result):给人读的报告,留下条目的文件按数量降序。
// 取数(列出测试文件、起 vitest)在 scripts/temp-leak-report.mjs 里。
// =============================================================

const LIST_START = 'NOT_YET_MIGRATED = new Set(['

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

function describeFailure(error) {
  if (error?.signal) return `signal ${error.signal}`
  if (typeof error?.status === 'number') return `exit ${error.status}`
  return String(error?.code ?? error?.message ?? error)
}

/**
 * 逐个运行 files;run(file) 跑一个测试文件并返回它在私有临时目录里留下的条目({ added })。
 * jobs > 1 时并行;每个文件各有自己的私有目录,所以并行不影响归因。
 */
export async function measureLeaks({ files, run, filter = [], jobs = 1, onResult = null }) {
  const selected = filter.length === 0 ? files : files.filter((file) => filter.some((part) => file.includes(part)))
  const rows = new Array(selected.length)
  let next = 0
  const worker = async () => {
    while (next < selected.length) {
      const index = next
      next += 1
      const file = selected[index]
      try {
        const { added = [] } = await run(file)
        rows[index] = { file, status: 'ok', added }
      } catch (error) {
        rows[index] = { file, status: describeFailure(error), added: [] }
      }
      onResult?.(rows[index])
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, selected.length)) }, worker))
  const leaking = rows.filter((row) => row.added.length > 0).sort((a, b) => b.added.length - a.added.length)
  return {
    rows,
    leaking,
    added: rows.reduce((count, row) => count + row.added.length, 0),
    failed: rows.filter((row) => row.status !== 'ok'),
  }
}

export function formatLeakReport(result) {
  const lines = result.rows.map(
    (row) => `${String(row.added.length).padStart(5)}  ${row.status.padEnd(12)}${row.file}`,
  )
  lines.push('')
  lines.push(
    `共跑 ${result.rows.length} 个文件;留下条目的 ${result.leaking.length} 个;残留合计 ${result.added}`,
  )
  if (result.leaking.length > 0) {
    lines.push('', '--- 留下条目的文件(按数量降序;括号里是它留在私有临时目录里的前几个名字)')
    for (const row of result.leaking) {
      const shown = row.added.slice(0, 4).join(', ')
      lines.push(`${String(row.added.length).padStart(5)}  ${row.file}  (${shown}${row.added.length > 4 ? ' …' : ''})`)
    }
  }
  if (result.failed.length > 0) {
    lines.push('', '--- 没跑完的文件(超时 / 非零退出;它们的数字不可信)')
    for (const row of result.failed) lines.push(`${row.status.padEnd(12)}${row.file}`)
  }
  return lines.join('\n')
}
