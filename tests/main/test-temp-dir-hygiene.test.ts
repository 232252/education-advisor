// =============================================================
// batch 208 — 测试临时目录盘点门禁(棘轮)
//
// 缺陷形态:测试文件直接 mkdtemp 而忘了清理 → 每跑一轮全量,系统临时目录就多出上千个目录
// (本机 2026-11-29 盘点:ea-scheduler 963 个、ea-atomic 321 个、ea-img 297 个……),
// 只等系统清理;各文件各写一套 afterEach 也容易漏。
//
// 契约:测试里建临时目录一律走 tests/main/helpers/temp-dir.ts(用例结束自动删除)。
// 还没迁移的文件列在 NOT_YET_MIGRATED 里,只许减少:
//   - 新文件直接 mkdtemp → 这里变红;
//   - 名单里的文件迁完之后必须同时从这里删掉 → 否则同样变红(名单不是摆设)。
//
// batch220:门禁从「只查 mkdtemp」扩到「直接引用系统临时目录的所有写法」(directTmpdirRefs)——
// `path.join(os.tmpdir(), '固定名')`、时间戳拼的路径、electron mock 指到临时目录根,这些都不走 mkdtemp,
// 此前没有任何东西拦着。只在断言 / 夹具文本里提到它的文件列在 READ_ONLY_TMPDIR 里,同样只许减少。
//
// 迁移优先级看实测(npm run test:leaks),不看「有没有 rm 调用」:2026-11-29 逐个运行名单里的
// 文件并对比系统临时目录,51 个里有 8 个每跑一轮都留目录(一轮全量合计 35–38 个),已在 batch211
// 迁走;剩下 43 个自己会清,实测零残留 —— 迁它们只是为了去掉各写一套的样板(失败路径上仍可能漏)。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { directTempDirCalls, directTmpdirRefs, listTestFiles } from '../../scripts/lib/test-temp-hygiene.mjs'

const root = join(import.meta.dirname, '../..')
const HELPER = 'tests/main/helpers/temp-dir.ts'
// 查的是「注释之外」的调用(scripts/lib/test-temp-hygiene.mjs):只在注释里提到它的文件不算
// (log-handler-utils.test.ts 就曾因为一句注释被列进名单,而它根本不建临时目录),本文件也不用排除自己。
// 其它测试不要在字符串 / 正则里写出那个调用的样子 —— 门禁只认文本。

/** 尚未迁移到 temp-dir 助手的测试文件。迁一个删一个。 */
const NOT_YET_MIGRATED = new Set([
  'src/main/services/dsh/__tests__/agents-home.test.ts',
  'src/main/services/dsh/__tests__/chat-modes.test.ts',
  'src/main/services/dsh/__tests__/dsh-model-settings.test.ts',
  'src/main/services/dsh/__tests__/hardening.test.ts',
  'src/main/services/dsh/__tests__/im-bot-model.test.ts',
  'src/main/services/dsh/__tests__/im-preset.test.ts',
  'src/main/services/dsh/__tests__/office-kit-service.test.ts',
  'src/main/services/dsh/__tests__/plugin-links.test.ts',
  'src/main/services/dsh/__tests__/pnpm-env.test.ts',
  'src/main/services/dsh/__tests__/provider-patch.test.ts',
  'src/main/services/dsh/__tests__/provider-profile-patch.test.ts',
  'src/main/services/dsh/__tests__/runtime.test.ts',
  'src/main/services/dsh/__tests__/session-workspace.test.ts',
  'src/main/services/dsh/__tests__/skill-mount.test.ts',
  'src/main/services/dsh/__tests__/tool-bridge-privacy.test.ts',
  'src/main/services/dsh/__tests__/tool-bridge.test.ts',
  'src/main/services/dsh/__tests__/welcome-notice.test.ts',
  'tests/main/agent-memory-service.test.ts',
  'tests/main/archive-zip-pdf-logical-name.test.ts',
  'tests/main/channels/weixin-persist-corrupt.test.ts',
  'tests/main/channels/yuanbao-fetch-attachment.test.ts',
  'tests/main/dist-orphans.test.ts',
  'tests/main/empty-dir.test.ts',
  'tests/main/feishu-bot-streaming.test.ts',
  'tests/main/grading-batch-from-files.test.ts',
  'tests/main/grading-expand-batch-collision.test.ts',
  'tests/main/grading-logical-name-collision.test.ts',
  'tests/main/image-tool-read.test.ts',
  'tests/main/memory-createdat-range.test.ts',
  'tests/main/memory-dedup-fullcontent.test.ts',
  'tests/main/memory-dedup-longcontent.test.ts',
  'tests/main/memory-write-race.test.ts',
  'tests/main/nsis-upgrade.test.ts',
  'tests/main/pack-budget.test.ts',
  'tests/main/packaging-release.test.ts',
  'tests/main/patch-electron-icon.test.ts',
  'tests/main/plugin-install-status.test.ts',
  'tests/main/third-party-qwenpaw-attribution.test.ts',
  'tests/main/utils/json-file.test.ts',
  'tests/main/webui-tls-expiry.test.ts',
  'tests/main/webui-tls-key-match.test.ts',
  'tests/main/webui-upload.test.ts',
])

/**
 * 只在断言 / 夹具文本里提到系统临时目录、不往那里写的测试文件(batch220)。
 * 行尾写原因;能迁走的就迁走、从名单里删掉。
 */
const READ_ONLY_TMPDIR = new Set([
  'tests/main/electron-mock.test.ts', // 断言助手的 userData 就建在系统临时目录之下
  'tests/main/fake-resources-helper.test.ts', // 同上
  'tests/main/temp-dir-helper.test.ts', // 助手自己的测试
  'tests/main/test-temp-hygiene.test.ts', // 扫描器的夹具文本
  'tests/main/scripts-trace-net.test.ts', // 子进程自测脚本的文本:连一个不存在的命名管道路径,只读
  'tests/e2e/harness-lazy-env.test.ts', // 数某前缀的目录来断言懒建,不往那里写
])

const sourceOf = (file: string): string => readFileSync(join(root, file), 'utf8')

describe('测试临时目录', () => {
  it('直接调用 mkdtemp 的测试文件只许在未迁移名单里,且名单里的每一个确实还没迁移', () => {
    const files = listTestFiles(root)
    expect(files.length).toBeGreaterThan(1000)
    const offenders = files.filter(
      (file) => file !== HELPER && directTempDirCalls(sourceOf(file)) > 0,
    )
    const unexpected = offenders.filter((file) => !NOT_YET_MIGRATED.has(file))
    const migrated = [...NOT_YET_MIGRATED].filter((file) => !offenders.includes(file))
    expect(unexpected, '新的直接 mkdtemp:请改用 tests/main/helpers/temp-dir.ts 的 tempDir / tempDirAsync').toEqual([])
    expect(migrated, '这些文件已迁移:请从 NOT_YET_MIGRATED 里删掉').toEqual([])
  })

  it('直接引用系统临时目录的测试文件只许在名单里,且名单里的每一个确实还引用', () => {
    // batch220:上一条只查 mkdtemp;`join(系统临时目录, '固定名')`、时间戳拼的路径、electron 的 getPath 指到
    // 临时目录根,这些写法都不走 mkdtemp,此前没有任何东西拦着
    const files = listTestFiles(root)
    const refs = (file: string) => directTmpdirRefs(sourceOf(file))
    const offenders = files.filter((file) => file !== HELPER && refs(file) > 0)
    const allowed = new Set([...NOT_YET_MIGRATED, ...READ_ONLY_TMPDIR])
    expect(
      offenders.filter((file) => !allowed.has(file)),
      '新的测试直接引用了系统临时目录:自建的目录用 fileTmpDir() 拼路径,一次性的用 tempDir(),electron 的 getPath 走 electronMock()',
    ).toEqual([])
    expect(
      [...READ_ONLY_TMPDIR].filter((file) => refs(file) === 0),
      '这些文件已不再直接引用:请从 READ_ONLY_TMPDIR 里删掉',
    ).toEqual([])
    expect(
      [...NOT_YET_MIGRATED].filter((file) => refs(file) === 0 && directTempDirCalls(sourceOf(file)) === 0),
      '这些文件已迁移:请从 NOT_YET_MIGRATED 里删掉',
    ).toEqual([])
  })
})
