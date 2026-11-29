// =============================================================
// batch 228 — 用了真实 cronService 的测试文件,文件级收尾必须先 shutdown()
//
// 缺陷形态:cron 的用户任务 / 调度覆盖落盘是 500ms 节流、异步的。测试文件跑完时,最后一轮
// beforeEach 留下的写盘可能「还没到点」,也可能「已开写、没落盘」—— vitest 的 worker 是被硬杀的,
// 没人等它;temp-dir 助手删了目录之后,在途写盘撞 ENOENT、重建父目录重试,把目录写回来
// (全量跑结尾偶发一行「补删 ← cron-service-expressions.test.ts」)。
//
// 契约:引用真实 cronService 的测试文件,在**文件级**收尾里先 `await cronService.shutdown()`
// (batch228 起它会等在途写盘落定)。文件级 = 顶格的 afterAll:各 describe 自己的收尾先跑,
// temp-dir 助手的清理(收集阶段登记,最早)最后跑 —— 夹在中间的才是它。
// 把 cron-service 整个 mock 掉、或只 import 纯函数(isTooAggressiveCron)的文件不受限。
//
// 只认文本:顶格 afterAll 的回调开头 300 个字符内要出现 shutdown 调用(它本来就该放在最前面 ——
// 放在 rm 后面会把刚删的目录写回来)。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listTestFiles, stripComments } from '../../scripts/lib/test-temp-hygiene.mjs'

const root = join(import.meta.dirname, '../..')
const SELF = 'tests/main/test-teardown-hygiene.test.ts'

const IMPORTS_CRON_SERVICE = /services\/cron-service['"]/
const MOCKS_CRON_SERVICE = /vi\.(?:mock|doMock)\(\s*['"][^'"]*services\/cron-service['"]/
const USES_SINGLETON = /\bcronService\s*[.}]/ // 成员访问,或解构 / as 前的裸名;import 语句不算
const FILE_LEVEL_SHUTDOWN = /^afterAll\((?:async\s*)?\(\)\s*=>\s*\{[\s\S]{0,300}?cronService\.shutdown\(\)/m

/** 用了真实 cronService、却没有文件级收尾的测试文件 */
function cronFilesWithoutFileLevelShutdown(
  files: string[],
  sourceOf: (file: string) => string,
): string[] {
  return files.filter((file) => {
    if (file === SELF) return false
    const source = stripComments(sourceOf(file))
    if (!IMPORTS_CRON_SERVICE.test(source) || MOCKS_CRON_SERVICE.test(source)) return false
    if (!USES_SINGLETON.test(source)) return false
    return !FILE_LEVEL_SHUTDOWN.test(source)
  })
}

const sourceOf = (file: string): string => readFileSync(join(root, file), 'utf8')

describe('测试收尾', () => {
  it('引用真实 cronService 的测试文件,文件级 afterAll 里先 shutdown()', () => {
    const offenders = cronFilesWithoutFileLevelShutdown(listTestFiles(root), sourceOf)
    expect(
      offenders,
      '这些文件用了真实的 cronService:在文件顶层写 afterAll(async () => { await cronService.shutdown(); … })(顶格;shutdown 放在最前面)',
    ).toEqual([])
  })
})
