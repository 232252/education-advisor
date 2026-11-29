// =============================================================
// batch 228 — 用了真实 cronService 的测试文件,文件级收尾必须先 shutdown()
// batch 263 — 同一条规矩扩到 settingsService:文件级收尾必须先 flush()
//
// 缺陷形态:cron 的用户任务 / 调度覆盖落盘、settings 的写盘都是节流 / 立即写且不等结果的。
// 测试文件跑完时,最后一轮留下的写盘可能「还没到点」,也可能「已开写、没落盘」—— vitest 的 worker
// 是被硬杀的,没人等它;temp-dir 助手删了目录之后,在途写盘撞 ENOENT、重建父目录重试,把目录写回来
// (全量跑结尾偶发一行「补删 ← cron-service-expressions.test.ts」;settings 这边是
// 「补删 ← settings-service-reject.test.ts」,五轮里出现一轮:只有第一组 describe 的收尾落定了写盘,
// 后面几组与最后一组里的 reset() 没人等)。
//
// 契约:引用真实 cronService / settingsService 的测试文件,在**文件级**收尾里先
// `await cronService.shutdown()` / `await settingsService.flush()`(返回即全部落定)。
// 文件级 = 顶格的 afterAll:各 describe 自己的收尾先跑,temp-dir 助手的清理(收集阶段登记,最早)
// 最后跑 —— 夹在中间的才是它。把服务整个 mock 掉、或只 import 纯函数的文件不受限;
// 用 electronMock() 的文件由它登记的收尾落定 settingsService(settleSettingsService),同样不受限。
//
// 只认文本:顶格 afterAll 的回调开头 300 个字符内要出现那一声收尾调用(它本来就该放在最前面 ——
// 放在 rm 后面会把刚删的目录写回来)。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listTestFiles, stripComments } from '../../scripts/lib/test-temp-hygiene.mjs'

const root = join(import.meta.dirname, '../..')
const SELF = 'tests/main/test-teardown-hygiene.test.ts'

interface SettleRule {
  /** 服务名,出现在失败信息里 */
  service: string
  /** 引用了这个服务模块 */
  importsModule: RegExp
  /** 把这个服务模块整个 mock 掉了 */
  mocksModule: RegExp
  /** 用到了单例:成员访问,或解构 / as 前的裸名;import 语句不算 */
  usesSingleton: RegExp
  /** 顶格 afterAll 的回调开头 300 个字符内要出现的收尾调用 */
  fileLevelCall: RegExp
  /** 文件里出现它就不受限:已经有别处替它落定 */
  settledElsewhere?: RegExp
}

const RULES: SettleRule[] = [
  {
    service: 'cronService',
    importsModule: /services\/cron-service['"]/,
    mocksModule: /vi\.(?:mock|doMock)\(\s*['"][^'"]*services\/cron-service['"]/,
    usesSingleton: /\bcronService\s*[.}]/,
    fileLevelCall: /^afterAll\((?:async\s*)?\(\)\s*=>\s*\{[\s\S]{0,300}?cronService\.shutdown\(\)/m,
  },
  {
    service: 'settingsService',
    importsModule: /services\/settings-service['"]/,
    mocksModule: /vi\.(?:mock|doMock)\(\s*['"][^'"]*services\/settings-service['"]/,
    usesSingleton: /\bsettingsService\s*[.}]/,
    fileLevelCall: /^afterAll\((?:async\s*)?\(\)\s*=>\s*\{[\s\S]{0,300}?settingsService\.flush\(\)/m,
    // electronMock() 登记的文件级收尾会先等真实 settingsService 落定(helpers/electron-mock.ts)
    settledElsewhere: /\belectronMock\(/,
  },
]

/** 这个测试文件受这条规矩约束吗:用了真实的服务单例,且没有别处替它落定 */
function isSubject(source: string, rule: SettleRule): boolean {
  if (!rule.importsModule.test(source) || rule.mocksModule.test(source)) return false
  if (!rule.usesSingleton.test(source)) return false
  return !(rule.settledElsewhere?.test(source) ?? false)
}

/** 受这条规矩约束、却没有文件级收尾的测试文件 */
function offendersFor(
  rule: SettleRule,
  files: string[],
  sourceOf: (file: string) => string,
): string[] {
  return files.filter((file) => {
    if (file === SELF) return false
    const source = stripComments(sourceOf(file))
    return isSubject(source, rule) && !rule.fileLevelCall.test(source)
  })
}

const sourceOf = (file: string): string => readFileSync(join(root, file), 'utf8')

describe('测试收尾', () => {
  const cases: Array<[string, SettleRule, string]> = [
    [
      'cronService.shutdown()',
      RULES[0],
      '在文件顶层写 afterAll(async () => { await cronService.shutdown(); … })(顶格;shutdown 放在最前面)',
    ],
    [
      'settingsService.flush()',
      RULES[1],
      '在文件顶层写 afterAll(async () => { await settingsService.flush(); … })(顶格;flush 放在最前面;用 electronMock() 的文件由它落定,不用写)',
    ],
  ]
  it.each(cases)('引用真实服务的测试文件,文件级 afterAll 里先 %s', (_call, rule, how) => {
    const offenders = offendersFor(rule, listTestFiles(root), sourceOf)
    expect(offenders, `这些文件用了真实的 ${rule.service}:${how}`).toEqual([])
  })
})

describe('规矩的边界(拿合成的源码试)', () => {
  const settings = RULES[1]

  it('describe 里的 afterAll 不算文件级:后面几组用例的写盘没人等', () => {
    const source = `
      import { settingsService } from '../../src/main/services/settings-service'
      describe('a', () => {
        afterAll(async () => { await settingsService.flush() })
        it('x', () => { settingsService.reset() })
      })
    `
    expect(isSubject(stripComments(source), settings)).toBe(true)
    expect(settings.fileLevelCall.test(stripComments(source))).toBe(false)
  })

  it('顶格的 afterAll 开头就 flush:合规', () => {
    // 顶格 = 行首没有缩进:合成源码的每一行都从第 0 列开始
    const source = [
      "import { settingsService } from '../../src/main/services/settings-service'",
      'afterAll(async () => {',
      '  await settingsService.flush()',
      '  await fsp.rm(tmpDir, { recursive: true, force: true })',
      '})',
      "it('x', () => { settingsService.reset() })",
    ].join('\n')
    const stripped = stripComments(source)
    expect(isSubject(stripped, settings)).toBe(true)
    expect(settings.fileLevelCall.test(stripped)).toBe(true)
  })

  it('把服务 mock 掉、或只 import 不用单例:不受限', () => {
    const mocked = `
      vi.mock('../../src/main/services/settings-service', () => ({ settingsService: {} }))
      it('x', () => { settingsService.update('a', 1) })
    `
    const pure = `import { DEFAULT_SETTINGS } from '../../src/main/services/settings-service'`
    expect(isSubject(stripComments(mocked), settings)).toBe(false)
    expect(isSubject(stripComments(pure), settings)).toBe(false)
  })

  it('用 electronMock() 的文件:它的收尾会落定 settingsService,不受限', () => {
    const source = [
      "vi.mock('electron', async () => (await import('./helpers/electron-mock')).electronMock())",
      "const { settingsService } = await import('../../src/main/services/settings-service')",
      "it('x', () => { settingsService.update('a', 1) })",
    ].join('\n')
    expect(isSubject(stripComments(source), settings)).toBe(false)
  })
})
