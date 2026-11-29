// =============================================================
// batch 224 — 运行时归档只装运行时文件
//
// 缺陷形态:build-dsh-archives 对 @deepseek-ai/* 包按顶层目录整份拷贝(package.json、lib、dist、
// docs…),别的包才有的那套「剔掉 source map / 类型声明 / README」对它不生效;别的包自己也还带着
// .ts 源码(模型 SDK 的 src/)。dsh 0.2.2-rc.5 上量出来:@deepseek-ai/* 一族 72.4 MiB 里 source map
// 占 33.7 MB / 3,098 个文件,类型声明 5.3 MB / 1,574 个,开发者文档 docs/ 9.1 MB / 559 个 ——
// 教师机上没有任何代码读它们,文件数却直接关系首启解压时间。
//
// 规则(scripts/lib/runtime-archive.mjs):
//   - 所有包同一套「开发与调试文件」规则:*.map、类型声明、.ts/.tsx/.mts/.cts/.jsx 源码不随包;
//   - @deepseek-ai/* 的包根下 docs/ 与 README* / CHANGELOG* 不随包(嵌在 skills/、references/ 里的
//     README 可能是给模型看的,留);
//   - package.json 永远带(有代码靠 require.resolve('<包>/package.json>') 探测包在不在)。
// 内容级守卫(同文件):
//   - findBrokenImports:裁掉之前先看每个随包 JS 文件的相对导入 —— 哪一个「只剩 .ts 源码这一个
//     解析目标」(Node 23.6 起默认支持直接加载 .ts),就点名报错,不让裁剪把某个包裁成加载即崩;
//   - junkInArchive:产物级核对(verify:dsh --dist)——归档里不许再出现这几类文件。
// =============================================================

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  findBrokenImports,
  isRuntimeArchivePath,
  junkInArchive,
  junkKind,
  relativeImportSpecifiers,
  summarizeDropped,
  walkRuntimeFiles,
} from '../../scripts/lib/runtime-archive.mjs'
import { tempDir } from './helpers/temp-dir'

describe('runtime archive path rule', () => {
  it('@deepseek-ai/*:运行目录里的 source map、类型声明不带;docs/ 与包根的 README / CHANGELOG 不带', () => {
    const pkg = '@deepseek-ai/dsh'
    expect(isRuntimeArchivePath(pkg, 'package.json')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'lib/bin.js')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'lib/bin.js.map')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'lib/types/x.d.ts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'dist/a.d.mts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'dist/a.d.cts.map')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'docs/architecture.md')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'docs/assets/a.png')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'README.md')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'CHANGELOG.md')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'README.i18n.yaml')).toBe(false)
    // 面向运行时的内容照常带:技能、参考资料、预设、补丁,以及嵌在它们里面的 README
    expect(isRuntimeArchivePath(pkg, 'cordis.patch.yml')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'presets/a.yml')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'references/a.md')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'skills/a/SKILL.md')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'skills/a/README.md')).toBe(true)
    // 顶层目录白名单不变:上游随包发的 src/ 本来就不带
    expect(isRuntimeArchivePath(pkg, 'src/index.ts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, '../x')).toBe(false)
    expect(isRuntimeArchivePath(pkg, '')).toBe(false)
  })

  it('别的包:.ts 源码与类型声明、source map、包根的 README 不带;运行文件照常', () => {
    const pkg = 'openai'
    expect(isRuntimeArchivePath(pkg, 'package.json')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'index.js')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'index.mjs')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'src/client.ts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'src/resources/x.ts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'lib/a.mts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'lib/a.cts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'index.d.ts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'index.d.mts')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'internal/a.js.map')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'README.md')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'CHANGELOG.md')).toBe(false)
    expect(isRuntimeArchivePath(pkg, '.DS_Store')).toBe(false)
    // 许可证要留(合规);别的包的 README 任何深度都剔(照旧;@deepseek-ai/* 才只动包根的)
    expect(isRuntimeArchivePath(pkg, 'LICENSE')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'LICENSE.md')).toBe(true)
    expect(isRuntimeArchivePath(pkg, 'helpers/README.md')).toBe(false)
    // 原有的结构规则不变:测试 / 示例目录、别的平台的二进制
    expect(isRuntimeArchivePath(pkg, 'test/a.js')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'lib/__tests__/a.js')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'examples/a.js')).toBe(false)
    expect(isRuntimeArchivePath(pkg, 'sharp-wasm32/a.wasm')).toBe(false)
    expect(isRuntimeArchivePath(pkg, '@img/sharp-win32-arm64/a.dll')).toBe(false)
  })

  it('junkKind 报出是哪一类(打包日志按类汇总用)', () => {
    expect(junkKind('openai', 'index.js.map')).toBe('sourcemap')
    expect(junkKind('openai', 'index.d.ts')).toBe('types')
    expect(junkKind('openai', 'src/a.ts')).toBe('source')
    expect(junkKind('@deepseek-ai/dsh', 'docs/a.md')).toBe('docs')
    expect(junkKind('@deepseek-ai/dsh', 'README.md')).toBe('readme')
    expect(junkKind('@deepseek-ai/dsh', 'skills/a/README.md')).toBeNull()
    expect(junkKind('openai', 'docs/a.md')).toBeNull()
    expect(junkKind('openai', 'README.md')).toBe('readme')
    expect(junkKind('openai', 'helpers/README.md')).toBe('readme')
    expect(junkKind('openai', 'lib/a.js')).toBeNull()
    expect(junkKind('openai', '.DS_Store')).toBe('junk')
  })
})

describe('relative import specifiers', () => {
  it('抽出相对路径的静态导入 / 导出 / require / 动态 import;裸包名与模板字符串不算', () => {
    const code = [
      "import { a } from './a.js'",
      "import './side-effect.js'",
      'import type { T } from "./types.js"',
      "export * from '../pub.js'",
      "export { b } from './b/index.js'",
      "const c = require('./c')",
      "const d = require('../d.json')",
      "const e = await import('./e.js')",
      "import fs from 'node:fs'",
      "import x from 'some-pkg'",
      "const y = require(`./tpl.js`)",
      "const z = require(dir + '/x.js')",
      "const w = fromage('./nope.js')",
    ].join('\n')
    expect(relativeImportSpecifiers(code)).toEqual([
      './a.js',
      './side-effect.js',
      './types.js',
      '../pub.js',
      './b/index.js',
      './c',
      '../d.json',
      './e.js',
    ])
  })
})

describe('findBrokenImports:裁剪之后,随包 JS 文件的相对导入不能只剩 .ts 源码这一个目标', () => {
  /** files:裁剪前的全量(含会被裁掉的);isKept:裁剪后还留不留;code:各文件内容 */
  const tree = (names: string[], code: Record<string, string> = {}) => {
    const all = names.map((name) => ({ name, abs: name }))
    const isKept = (name: string) => isRuntimeArchivePath('openai', name)
    return findBrokenImports({
      files: all,
      isKept,
      read: (abs) => code[abs] ?? '',
    })
  }

  it('没有 JS 兄弟文件、只有 .ts 的相对导入 → 点名报错(无后缀 / .js 改写 / 显式 .ts 三种写法)', () => {
    const broken = tree(
      ['lib/a.js', 'lib/b.ts', 'lib/c.js', 'lib/d.js', 'lib/d.ts', 'lib/e.js', 'lib/f.mts', 'lib/g.js', 'lib/h.ts', 'lib/i.js', 'lib/j.tsx'],
      {
        'lib/a.js': "import x from './b'",
        'lib/c.js': "import x from './d'",
        'lib/e.js': "import x from './f.mjs'",
        'lib/g.js': "import x from './h.js'",
        'lib/i.js': "import x from './j'",
      },
    )
    expect(broken.map((b) => `${b.importer} → ${b.specifier}`).sort()).toEqual([
      'lib/a.js → ./b',
      'lib/e.js → ./f.mjs',
      'lib/g.js → ./h.js',
      'lib/i.js → ./j',
    ])
    // 报错里带上「裁剪前的哪个文件是它唯一的目标」,修的人不用再找
    expect(broken[0]?.only).toBe('lib/b.ts')
  })

  it('JS 与 .ts 并存、只有类型声明、或者根本解析不到的,都不算', () => {
    const broken = tree(
      ['lib/a.js', 'lib/b.js', 'lib/b.ts', 'lib/c.js', 'lib/d.d.ts', 'lib/e.js', 'lib/f.js', 'lib/g.js', 'lib/i.js', 'lib/i.json', 'lib/j.js', 'lib/k/index.js', 'lib/k/index.ts'],
      {
        'lib/a.js': "import x from './b'",
        'lib/c.js': "import x from './d'",
        'lib/e.js': "import x from './missing'",
        'lib/g.js': "import x from './h'",
        'lib/f.js': "import x from './i'",
        'lib/j.js': "import x from './k'",
      },
    )
    expect(broken).toEqual([])
  })

  it('只看随包的 JS / JSON 文件;被裁掉的文件自己引用了什么不管', () => {
    const broken = tree(['lib/a.ts', 'lib/b.js', 'lib/c.ts'], {
      'lib/a.ts': "import x from './c'",
    })
    expect(broken).toEqual([])
  })

  it('测试文件(*.test.js / *.spec.js)里的相对导入不参与判定:没有运行时代码加载它们', () => {
    // 上游仓库的写法:测试直接 import .ts 源码(minisearch 就是这样);随包带着也无妨
    const broken = tree(['lib/a.test.js', 'lib/a.ts', 'lib/b.spec.js', 'lib/b.ts', 'lib/c.js', 'lib/e.js'], {
      'lib/a.test.js': "import x from './a'",
      'lib/b.spec.js': "import x from './b'",
      'lib/c.js': "import x from './e'",
    })
    expect(broken).toEqual([])
  })

  it('import() 里相对路径也是导入;目录导入只有 index.ts 时同样算', () => {
    const broken = tree(['lib/a.js', 'lib/dir/index.ts', 'lib/b.js', 'lib/b2.js'], {
      'lib/a.js': "const m = await import('./dir')",
      'lib/b.js': "export * from './b2'",
    })
    expect(broken.map((b) => b.importer)).toEqual(['lib/a.js'])
    expect(broken[0]?.only).toBe('lib/dir/index.ts')
  })
})

describe('junkInArchive:产物级核对', () => {
  it('归档里出现 source map / 类型声明 / .ts 源码 / deepseek 包的 docs / README 都点名;package.json、许可证与 deepseek 技能目录里的 README 不算', () => {
    const names = [
      'node_modules/@deepseek-ai/dsh/package.json',
      'node_modules/@deepseek-ai/dsh/lib/bin.js',
      'node_modules/@deepseek-ai/dsh/skills/a/README.md',
      'node_modules/@deepseek-ai/dsh/docs/a.md',
      'node_modules/@deepseek-ai/dsh/README.md',
      'node_modules/openai/index.js',
      'node_modules/openai/src/client.ts',
      'node_modules/openai/index.d.ts',
      'node_modules/openai/internal/a.js.map',
      'node_modules/openai/LICENSE',
      'node_modules/openai/helpers/README.md',
      'node_modules/@deepseek-ai/dsh-client-ui-x/dist/a.d.cts.map',
    ]
    expect(junkInArchive(names).map((o) => `${o.kind}: ${o.name}`)).toEqual([
      'docs: node_modules/@deepseek-ai/dsh/docs/a.md',
      'readme: node_modules/@deepseek-ai/dsh/README.md',
      'source: node_modules/openai/src/client.ts',
      'types: node_modules/openai/index.d.ts',
      'sourcemap: node_modules/openai/internal/a.js.map',
      'readme: node_modules/openai/helpers/README.md',
      'sourcemap: node_modules/@deepseek-ai/dsh-client-ui-x/dist/a.d.cts.map',
    ])
    expect(junkInArchive(['node_modules/openai/package.json', 'node_modules/openai/index.mjs'])).toEqual([])
  })
})

describe('walkRuntimeFiles', () => {
  const write = (dir: string, rel: string, text = 'x') => {
    const path = join(dir, ...rel.split('/'))
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
    return path
  }

  it('走真实的包目录:留下的与裁掉的分开,裁掉的带类别与字节数;按类别汇总', () => {
    const dir = tempDir('ea-runtime-archive-')
    const text = {
      'lib/a.js': 'module.exports = 1',
      'lib/a.js.map': '{"version":3}',
      'lib/a.d.ts': 'export declare const a: number',
      'docs/x.md': 'developer docs',
      'skills/s/README.md': 'for the model',
    }
    write(dir, 'package.json', '{}')
    write(dir, 'README.md', 'readme')
    for (const [rel, body] of Object.entries(text)) write(dir, rel, body)
    write(dir, 'src/index.ts', 'export {}')
    const { kept, dropped } = walkRuntimeFiles(dir, '@deepseek-ai/dsh')
    expect(kept.map((f) => f.rel).sort()).toEqual(['lib/a.js', 'package.json', 'skills/s/README.md'])
    // 包根的 README.md 与 src/ 不在顶层白名单里:整个不算候选,不计入「裁掉的」
    expect(dropped.map((d) => `${d.kind} ${d.rel}`).sort()).toEqual([
      'docs docs/x.md',
      'sourcemap lib/a.js.map',
      'types lib/a.d.ts',
    ])
    expect(summarizeDropped(dropped)).toEqual([
      ['types', { files: 1, bytes: Buffer.byteLength(text['lib/a.d.ts']) }],
      ['docs', { files: 1, bytes: Buffer.byteLength(text['docs/x.md']) }],
      ['sourcemap', { files: 1, bytes: Buffer.byteLength(text['lib/a.js.map']) }],
    ])
  })

  it('符号链接跟着目标走(链接到的目录按目标内容算;文件链接在没有权限的 Windows 上建不出来,那一段由 macOS / Linux 的 CI 盖)', () => {
    const root = tempDir('ea-runtime-archive-link-')
    const real = join(root, 'real')
    const pkg = join(root, 'pkg')
    mkdirSync(real, { recursive: true })
    mkdirSync(pkg, { recursive: true })
    write(real, 'a.js', 'module.exports = 1')
    write(real, 'b.js.map', '{}')
    write(pkg, 'package.json', '{}')
    symlinkSync(real, join(pkg, 'lib'), 'junction')
    let fileLink = true
    try {
      symlinkSync(join(real, 'a.js'), join(pkg, 'a-link.js'), 'file')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err
      fileLink = false
    }
    const { kept, dropped } = walkRuntimeFiles(pkg, 'openai')
    expect(kept.map((f) => f.rel).sort()).toEqual(
      fileLink ? ['a-link.js', 'lib/a.js', 'package.json'] : ['lib/a.js', 'package.json'],
    )
    expect(dropped.map((d) => d.rel)).toEqual(['lib/b.js.map'])
  })
})

describe('build-dsh-archives wiring', () => {
  it('归档之前先跑导入守卫;守卫红了就带着「谁导入、目标是谁」退出,不写 zip', () => {
    const script = readFileSync(join(import.meta.dirname, '../../scripts/build-dsh-archives.mjs'), 'utf8')
    const guard = script.indexOf('findBrokenImports(')
    const zip = script.indexOf('writeZip(entries, outPath)')
    expect(guard).toBeGreaterThan(0)
    expect(zip).toBeGreaterThan(guard)
    expect(script).toContain("from './lib/runtime-archive.mjs'")
  })
})
