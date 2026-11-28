// =============================================================
// QwenPaw 归属声明 —— 渠道适配器里有从 QwenPaw(Apache-2.0)移植/改写而来的代码,
// 许可全文与归属必须随仓库和安装包一起走。
//
// 契约:
//   1) 上游 LICENSE 的逐字副本在库,sha256 与 scripts/lib/repo-notices.mjs 登记值一致;
//   2) collectRepoNotices 正常返回(打包时并入 resources/THIRD-PARTY-NOTICES.txt);
//      文件缺失或被改动 → 抛错(合规文本不许静默漏发);
//   3) THIRD-PARTY-NOTICES.md 有 QwenPaw 条目,写明上游地址与 sha256;
//   4) 凡是源码里注明源自 QwenPaw 的适配器目录,都必须出现在归属条目的路径里
//      (新增移植目录而忘了补声明 → 这里红)。
// =============================================================

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { collectRepoNotices, REPO_DERIVED_WORKS } from '../../scripts/lib/repo-notices.mjs'

const ROOT = join(import.meta.dirname, '../..')
const qwenpaw = REPO_DERIVED_WORKS.find((w) => w.id === 'QwenPaw')
const noticesMd = readFileSync(join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8')

const tmpDirs: string[] = []
afterEach(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true })
  tmpDirs.length = 0
})

describe('QwenPaw 归属许可', () => {
  it('登记了 QwenPaw(Apache-2.0),上游许可文本在库且 sha256 与登记值一致', () => {
    expect(qwenpaw).toMatchObject({ license: 'Apache-2.0' })
    expect(qwenpaw?.upstream).toBe('https://github.com/agentscope-ai/QwenPaw')
    const bytes = readFileSync(join(ROOT, qwenpaw?.file ?? ''))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(qwenpaw?.sha256)
    // 文本确实是 Apache-2.0 且带上游版权行
    const text = bytes.toString('utf8')
    expect(text).toContain('Apache License')
    expect(text).toContain('Version 2.0, January 2004')
    expect(text).toContain('Copyright 2025 The QwenPaw Authors')
  })

  it('collectRepoNotices 返回可直接聚合的条目(打包时并入 THIRD-PARTY-NOTICES.txt)', () => {
    const entries = collectRepoNotices(ROOT)
    expect(entries).toHaveLength(REPO_DERIVED_WORKS.length)
    const entry = entries.find((e) => e.source.startsWith('QwenPaw'))
    expect(entry?.source).toContain('Apache-2.0')
    expect(entry?.source).toContain('https://github.com/agentscope-ai/QwenPaw')
    expect(entry?.content).toContain('Copyright 2025 The QwenPaw Authors')
  })

  it('许可文本被改动或缺失 → 抛错,不许静默漏发', () => {
    // 缺失
    const emptyRoot = mkdtempSync(join(tmpdir(), 'repo-notices-missing-'))
    tmpDirs.push(emptyRoot)
    expect(() => collectRepoNotices(emptyRoot)).toThrow(/缺少 QwenPaw 的许可文本/)

    // 被改动(哪怕只多一个字节)
    const tamperedRoot = mkdtempSync(join(tmpdir(), 'repo-notices-tampered-'))
    tmpDirs.push(tamperedRoot)
    const target = join(tamperedRoot, qwenpaw?.file ?? '')
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, `${readFileSync(join(ROOT, qwenpaw?.file ?? ''), 'utf8')}x`)
    expect(() => collectRepoNotices(tamperedRoot)).toThrow(/sha256 不符/)
  })

  it('THIRD-PARTY-NOTICES.md 有 QwenPaw 条目: 上游地址、版权行、sha256、许可文件路径', () => {
    const section = noticesMd.slice(
      noticesMd.indexOf('### QwenPaw channel logic'),
      noticesMd.indexOf('## npm dependencies'),
    )
    expect(section.length).toBeGreaterThan(200)
    expect(section).toContain('https://github.com/agentscope-ai/QwenPaw')
    expect(section).toContain('Copyright 2025 The QwenPaw Authors')
    expect(section).toContain(qwenpaw?.sha256 ?? 'NO_SHA')
    expect(section).toContain('THIRD-PARTY-LICENSES/QwenPaw/LICENSE')
  })

  it('源码里注明源自 QwenPaw 的适配器目录,都出现在归属条目里', () => {
    const adaptersDir = join(ROOT, 'src/main/services/channels/adapters')
    const referencing = new Set<string>()
    for (const dir of readdirSync(adaptersDir, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      const files = readdirSync(join(adaptersDir, dir.name)).filter((f) => f.endsWith('.ts'))
      // manifest 的 `qwenpawKey` 只是目录对照用的元数据,不代表代码移植自 QwenPaw
      const mentions = files.some((f) =>
        readFileSync(join(adaptersDir, dir.name, f), 'utf8')
          .split(/\r?\n/)
          .some((line) => !/qwenpawKey/i.test(line) && /qwenpaw/i.test(line)),
      )
      if (mentions) referencing.add(dir.name)
    }
    expect([...referencing].sort()).toEqual(['_shared', 'feishu', 'qq', 'weixin', 'xiaoyi', 'yuanbao'])
    const section = noticesMd.slice(
      noticesMd.indexOf('### QwenPaw channel logic'),
      noticesMd.indexOf('## npm dependencies'),
    )
    for (const dir of referencing) {
      expect(section, `归属条目缺少目录 ${dir}`).toContain(dir)
    }
  })

  it('after-pack-trim 聚合时会带上仓库内许可(不是只扫 node_modules)', () => {
    const afterPack = readFileSync(join(ROOT, 'scripts/after-pack-trim.mjs'), 'utf8')
    expect(afterPack).toContain("from './lib/repo-notices.mjs'")
    expect(afterPack).toMatch(/notices\.push\(\.\.\.collectRepoNotices\(ROOT\)\)/)
  })
})
