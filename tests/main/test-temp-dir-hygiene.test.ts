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
// 迁移优先级看实测(npm run test:leaks),不看「有没有 rm 调用」:2026-11-29 逐个运行名单里的
// 文件并对比系统临时目录,51 个里仍会留目录的只有 8 个(一轮全量合计 35–38 个):
//   dsh-im-host 11、weixin-connection-engine 8–9、weixin-media-size-guard 8、
//   weixin-cursor-order 3–4、mcp-spawn-env 2、agent-privacy-file-tools 1–2、
//   channels/dingtalk-reply-session 1、weixin-parsing-persist 1;其余 43 个自己会清,
//   迁它们只是为了去掉各写一套的样板(失败路径上仍可能漏)。
// =============================================================

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { directTempDirCalls } from '../../scripts/lib/test-temp-hygiene.mjs'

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
  'tests/e2e/user-flow-simulation.test.tsx',
  'tests/main/agent-memory-service.test.ts',
  'tests/main/agent-privacy-file-tools.test.ts',
  'tests/main/archive-zip-pdf-logical-name.test.ts',
  'tests/main/channels/dingtalk-reply-session.test.ts',
  'tests/main/channels/weixin-persist-corrupt.test.ts',
  'tests/main/channels/yuanbao-fetch-attachment.test.ts',
  'tests/main/dist-orphans.test.ts',
  'tests/main/dsh-im-host.test.ts',
  'tests/main/empty-dir.test.ts',
  'tests/main/feishu-bot-streaming.test.ts',
  'tests/main/grading-batch-from-files.test.ts',
  'tests/main/grading-expand-batch-collision.test.ts',
  'tests/main/grading-logical-name-collision.test.ts',
  'tests/main/image-tool-read.test.ts',
  'tests/main/mcp-spawn-env.test.ts',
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
  'tests/main/weixin-connection-engine.test.ts',
  'tests/main/weixin-cursor-order.test.ts',
  'tests/main/weixin-media-size-guard.test.ts',
  'tests/main/weixin-parsing-persist.test.ts',
])

const toPosix = (p: string): string => p.split('\\').join('/')
const isTestFile = (p: string): boolean =>
  /\.(test|spec)\.(ts|tsx|mjs)$/.test(p) || /__tests__\/[^/]+\.(ts|tsx|mjs)$/.test(p)

function testFilesUnder(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) testFilesUnder(full, out)
    else if (isTestFile(toPosix(full))) out.push(toPosix(full))
  }
  return out
}

describe('测试临时目录', () => {
  it('直接调用 mkdtemp 的测试文件只许在未迁移名单里,且名单里的每一个确实还没迁移', () => {
    const files = [...testFilesUnder(join(root, 'tests')), ...testFilesUnder(join(root, 'src'))]
    expect(files.length).toBeGreaterThan(1000)
    const offenders = files
      .map((file) => toPosix(file.slice(root.length + 1)))
      .filter((file) => file !== HELPER && directTempDirCalls(readFileSync(join(root, file), 'utf8')) > 0)
    const unexpected = offenders.filter((file) => !NOT_YET_MIGRATED.has(file))
    const migrated = [...NOT_YET_MIGRATED].filter((file) => !offenders.includes(file))
    expect(unexpected, '新的直接 mkdtemp:请改用 tests/main/helpers/temp-dir.ts 的 tempDir / tempDirAsync').toEqual([])
    expect(migrated, '这些文件已迁移:请从 NOT_YET_MIGRATED 里删掉').toEqual([])
  })
})
