import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Plugin } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MAIN_OUTDIR_ENTRIES,
  collectLiveFiles,
  collectOrphans,
  findOrphanFiles,
  formatOrphanReport,
} from '../../scripts/lib/dist-orphans.mjs'

const root = join(import.meta.dirname, '../..')
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ea-orphans-'))
  dirs.push(dir)
  return dir
}

function write(dir: string, name: string, content: string) {
  writeFileSync(join(dir, name), content)
  return content.length
}

/** 一个「构建过两次」的 dist/main:本次 6 个 live 产物 + 5 个上一次的残留 + 2 个不在回收范围的条目 */
function pollutedDir() {
  const dir = tempDir()
  write(dir, 'index.cjs', 'const a = require("./agent-service-A1b2C3d4.cjs");\nimport("./cron-service-B2c3D4e5.cjs")\n')
  write(dir, 'agent-service-A1b2C3d4.cjs', "require('./identify-papers-C3d4E5f6.cjs')\n//# sourceMappingURL=agent-service-A1b2C3d4.cjs.map\n")
  write(dir, 'agent-service-A1b2C3d4.cjs.map', '{"version":3}')
  write(dir, 'cron-service-B2c3D4e5.cjs', 'module.exports = {}')
  write(dir, 'identify-papers-C3d4E5f6.cjs', 'module.exports = {}')
  write(dir, 'preload.cjs', 'require("electron")')
  const stale = new Map<string, number>()
  for (const name of [
    'identify-papers-D4e5F6a7.cjs',
    'identify-papers-E5f6A7b8.cjs',
    'openai-F6a7B8c9.cjs',
    'rolldown-runtime-A7b8C9d0.cjs',
    'stale.cjs.map',
  ]) {
    stale.set(name, write(dir, name, `// ${name}`))
  }
  write(dir, 'notes.txt', 'not a build output')
  mkdirSync(join(dir, 'assets'))
  write(dir, 'assets/old.cjs', 'subdirectory, out of scope')
  return { dir, stale }
}

const names = (list: { name: string }[]) => list.map((x) => x.name).sort()

const LIVE = [
  'agent-service-A1b2C3d4.cjs',
  'agent-service-A1b2C3d4.cjs.map',
  'cron-service-B2c3D4e5.cjs',
  'identify-papers-C3d4E5f6.cjs',
  'index.cjs',
  'preload.cjs',
].sort()

describe('dist/main orphan detection', () => {
  it('follows same-directory references from the entries and reports everything else as stale', () => {
    const { dir, stale } = pollutedDir()
    const result = findOrphanFiles(dir)
    expect(result.exists).toBe(true)
    expect(result.undecidable).toBe(false)
    expect(result.ok).toBe(false)
    expect(result.entriesPresent).toEqual(['index.cjs', 'preload.cjs'])
    expect(result.live).toEqual(LIVE)
    expect(names(result.orphans)).toEqual([...stale.keys()].sort())
    expect(result.orphanBytes).toBe([...stale.values()].reduce((a, b) => a + b, 0))
    expect(result.kept).toEqual(['assets', 'notes.txt'])
  })

  it('is undecidable, not "everything is stale", when no entry exists', () => {
    const dir = tempDir()
    write(dir, 'agent-service-A1b2C3d4.cjs', 'module.exports = {}')
    const result = findOrphanFiles(dir)
    expect(result.undecidable).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.orphans).toEqual([])
    expect(collectOrphans(dir).removed).toEqual([])
    expect(readdirSync(dir)).toEqual(['agent-service-A1b2C3d4.cjs'])
  })

  it('reports a missing directory instead of throwing', () => {
    const result = findOrphanFiles(join(tempDir(), 'dist', 'main'))
    expect(result.exists).toBe(false)
    expect(result.undecidable).toBe(true)
    expect(result.ok).toBe(false)
  })

  it('walks a reference cycle between live chunks without hanging', () => {
    const dir = tempDir()
    write(dir, 'index.cjs', 'require("./a-A1b2C3d4.cjs")')
    write(dir, 'a-A1b2C3d4.cjs', 'require("./b-B2c3D4e5.cjs")')
    write(dir, 'b-B2c3D4e5.cjs', 'require("./a-A1b2C3d4.cjs")')
    const result = findOrphanFiles(dir)
    expect(result.ok).toBe(true)
    expect(result.live).toEqual(['a-A1b2C3d4.cjs', 'b-B2c3D4e5.cjs', 'index.cjs'].sort())
  })

  it('only follows flat same-directory names, never packages, parent paths or subdirectories', () => {
    const dir = tempDir()
    write(dir, 'index.cjs', [
      'require("electron")',
      'require("@earendil-works/pi-ai/compat")',
      'require("../outside.cjs")',
      'require("./sub/inside.cjs")',
      'require("..\\\\..\\\\evil.cjs")',
      'require("./does-not-exist-A1b2C3d4.cjs")',
      'require("./real-D4e5F6a7.cjs")',
      'const source = "./notes.txt"',
    ].join('\n'))
    write(dir, 'real-D4e5F6a7.cjs', 'module.exports = {}')
    write(dir, 'evil-B3c4D5e6.cjs', 'module.exports = {}')
    const result = findOrphanFiles(dir)
    expect(result.live).toEqual(['index.cjs', 'real-D4e5F6a7.cjs'].sort())
    expect(names(result.orphans)).toEqual(['evil-B3c4D5e6.cjs'])
  })

  it('never treats directories or links as collection candidates', () => {
    const dir = tempDir()
    write(dir, 'index.cjs', 'module.exports = {}')
    mkdirSync(join(dir, 'looks-like-a-chunk-A1b2C3d4.cjs'))
    const elsewhere = tempDir()
    write(elsewhere, 'payload.cjs', 'must survive')
    // junction:Windows 上不需要管理员权限的目录链接
    symlinkSync(elsewhere, join(dir, 'link-A1b2C3d4.cjs'), 'junction')
    const result = collectOrphans(dir)
    expect(result.orphans).toEqual([])
    expect(result.kept.sort()).toEqual(['link-A1b2C3d4.cjs', 'looks-like-a-chunk-A1b2C3d4.cjs'])
    expect(result.removed).toEqual([])
    expect(readdirSync(elsewhere)).toEqual(['payload.cjs'])
  })

  it('keeps the entries list pinned to the real build outputs', () => {
    expect(MAIN_OUTDIR_ENTRIES).toEqual(['index.cjs', 'preload.cjs'])
    expect(collectLiveFiles(pollutedDir().dir).live).toEqual(LIVE)
  })
})

describe('dist/main orphan collection', () => {
  it('deletes only the orphans and keeps entries, live chunks and out-of-scope entries', () => {
    const { dir, stale } = pollutedDir()
    const result = collectOrphans(dir)
    expect(names(result.removed)).toEqual([...stale.keys()].sort())
    expect(result.errors).toEqual([])
    expect(result.skipped).toEqual([])
    expect(result.orphanBytes).toBe([...stale.values()].reduce((a, b) => a + b, 0))
    expect(readdirSync(dir).sort()).toEqual([...LIVE, 'assets', 'notes.txt'].sort())
    expect(readFileSync(join(dir, 'preload.cjs'), 'utf8')).toBe('require("electron")')
    expect(findOrphanFiles(dir).ok).toBe(true)
  })

  it('leaves an orphan alone when it is newer than every live file (a concurrent writer)', () => {
    const dir = tempDir()
    write(dir, 'index.cjs', 'module.exports = {}')
    write(dir, 'from-another-build-A1b2C3d4.cjs', 'module.exports = {}')
    const future = new Date(Date.now() + 60_000)
    utimesSync(join(dir, 'from-another-build-A1b2C3d4.cjs'), future, future)
    const result = collectOrphans(dir)
    expect(result.removed).toEqual([])
    expect(result.skipped).toEqual(['from-another-build-A1b2C3d4.cjs'])
    expect(readdirSync(dir)).toEqual(['from-another-build-A1b2C3d4.cjs', 'index.cjs'])
    // 门禁视角它仍然是残留:不能带着它打包
    expect(findOrphanFiles(dir).ok).toBe(false)
  })

  it('reports a file it could not delete instead of throwing or pretending success', () => {
    const dir = pollutedDir().dir
    const failing = (path: string) => {
      if (path.endsWith('openai-F6a7B8c9.cjs')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }
    const result = collectOrphans(dir, { remove: failing })
    expect(result.removed).toHaveLength(4)
    expect(result.errors).toEqual(['openai-F6a7B8c9.cjs: EBUSY'])
    expect(readdirSync(dir)).toContain('openai-F6a7B8c9.cjs')
    expect(findOrphanFiles(dir).ok).toBe(false)
  })
})

describe('dist/main orphan report', () => {
  it('maps the four outcomes to exit codes and readable lines', () => {
    const missing = formatOrphanReport(findOrphanFiles(join(tempDir(), 'dist', 'main')))
    expect(missing.code).toBe(2)
    expect(missing.lines.join('\n')).toContain('npm run build')

    const noEntry = tempDir()
    write(noEntry, 'chunk-A1b2C3d4.cjs', '')
    const undecidable = formatOrphanReport(findOrphanFiles(noEntry))
    expect(undecidable.code).toBe(1)
    expect(undecidable.lines.join('\n')).toContain('index.cjs')

    const dirty = formatOrphanReport(findOrphanFiles(pollutedDir().dir))
    expect(dirty.code).toBe(1)
    expect(dirty.lines[0]).toContain('FAIL')
    expect(dirty.lines[0]).toContain('5')
    expect(dirty.lines.join('\n')).toContain('openai-F6a7B8c9.cjs')

    const clean = tempDir()
    write(clean, 'index.cjs', 'require("./chunk-A1b2C3d4.cjs")')
    write(clean, 'chunk-A1b2C3d4.cjs', '')
    const pass = formatOrphanReport(findOrphanFiles(clean))
    expect(pass.code).toBe(0)
    expect(pass.lines.join('\n')).toContain('PASS')
  })
})

describe('orphan collection wiring', () => {
  it('the main Vite config collects orphans after each successful write', async () => {
    const { default: config } = (await import('../../vite.config.main.ts')) as unknown as { default: { plugins: Plugin[] } }
    const plugin = config.plugins.find((p) => p && p.name === 'ea:gc-main-outdir') as Plugin | undefined
    expect(plugin).toBeDefined()
    expect(plugin?.apply).toBe('build')
    expect(typeof plugin?.writeBundle).toBe('function')

    const { dir, stale } = pollutedDir()
    const hook = plugin?.writeBundle as unknown as (this: unknown, options: { dir: string }) => void
    hook.call({ info: () => {}, warn: () => {} }, { dir })
    expect(readdirSync(dir).filter((name) => stale.has(name))).toEqual([])
    expect(readdirSync(dir)).toContain('preload.cjs')
    expect(readdirSync(dir)).toContain('notes.txt')
  })

  it('does nothing when the write options carry no directory', async () => {
    const { default: config } = (await import('../../vite.config.main.ts')) as unknown as { default: { plugins: Plugin[] } }
    const plugin = config.plugins.find((p) => p && p.name === 'ea:gc-main-outdir') as Plugin
    const { dir } = pollutedDir()
    const hook = plugin.writeBundle as unknown as (this: unknown, options: { dir?: string }) => void
    hook.call({ info: () => {}, warn: () => {} }, {})
    expect(readdirSync(dir)).toContain('openai-F6a7B8c9.cjs')
  })

  it('the preload build still shares the directory without owning the collection', async () => {
    const { default: config } = (await import('../../vite.config.preload.ts')) as unknown as { default: { plugins?: unknown[]; build: { emptyOutDir: boolean } } }
    expect(config.build.emptyOutDir).toBe(false)
    expect(JSON.stringify(config.plugins ?? [])).not.toContain('ea:gc-main-outdir')
    const main = readFileSync(join(root, 'vite.config.main.ts'), 'utf8')
    expect(main).toContain('emptyOutDir: false')
    expect(main).toContain("from './scripts/lib/dist-orphans.mjs'")
  })

  it('the pack wrapper refuses orphans and a dist/main without both entries', () => {
    const wrapper = readFileSync(join(root, 'scripts', 'run-electron-builder.mjs'), 'utf8')
    expect(wrapper).toContain("from './lib/dist-orphans.mjs'")
    expect(wrapper).toContain('findOrphanFiles(')
    expect(wrapper).toContain("'index.cjs', 'preload.cjs'")
  })

  it('check:bundle runs the orphan guard after the build', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts['check:bundle']).toContain('scripts/dist-orphans-check.mjs')
    expect(pkg.scripts['check:bundle']).toContain('bundle-shape-check.mjs')
  })
})
