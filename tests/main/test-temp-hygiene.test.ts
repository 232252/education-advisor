// =============================================================
// batch 208 — 测试临时目录卫生的源码扫描(scripts/lib/test-temp-hygiene.mjs)
//
// 缺陷形态:门禁与泄漏报告都要回答「这个测试文件有没有直接建临时目录」。按整份源码的
// 文本查会把注释也算进去 —— log-handler-utils.test.ts 只因一句「不能在这里调 …」的注释
// 被列进未迁移名单,而它根本不建临时目录。所以先去注释,再查。
//
// 契约:
//   - stripComments 去掉 // 与 /* */ 注释;字符串、模板字符串里的内容原样保留;
//     注释里的换行留成空行(行号不变);
//   - directTempDirCalls 数注释之外的调用(同步 / 异步两种拼法都算);
//   - 字符串、正则里写出的那个样子仍然算 —— 只认文本,不做语法分析(已写明的局限)。
//
// 注意:本文件不能直接写出那个调用的样子(门禁按文本查测试源码),
// 所以下面的夹具用 {M} 占位、运行时拼出来。
// =============================================================

import { describe, expect, it } from 'vitest'
import { directTempDirCalls, directTmpdirRefs, stripComments } from '../../scripts/lib/test-temp-hygiene.mjs'

/** 把夹具里的 {M} 换成那个调用的名字 */
const sourceOf = (fixture: string): string => fixture.replaceAll('{M}', ['mkd', 'temp'].join(''))

describe('stripComments', () => {
  it('removes line comments and keeps every newline', () => {
    const source = sourceOf(['const a = 1 // 用 {M}Sync 建目录', 'const b = 2'].join('\n'))
    expect(stripComments(source)).toBe('const a = 1 \nconst b = 2')
  })

  it('blanks block comments but keeps the newlines inside them', () => {
    const source = sourceOf(['/*', ' * 不能在这里调 fs.{M}Sync(', ' */', 'const a = 1'].join('\n'))
    const lines = stripComments(source).split('\n')
    expect(lines).toHaveLength(4)
    // 注释占的三行只剩空白,第四行原样
    expect(lines.slice(0, 3).every((line) => line.trim() === '')).toBe(true)
    expect(lines[3]).toBe('const a = 1')
  })

  it('leaves strings and template literals alone, including escaped quotes', () => {
    const source = sourceOf(
      [
        "const url = 'https://example.test/a' // 真正的注释",
        'const tpl = `not a comment: {M}Sync( // still code`',
        "const quoted = 'it\\'s // fine'",
      ].join('\n'),
    )
    expect(stripComments(source)).toBe(
      [
        "const url = 'https://example.test/a' ",
        'const tpl = `not a comment: ' + ['mkd', 'temp'].join('') + 'Sync( // still code`',
        "const quoted = 'it\\'s // fine'",
      ].join('\n'),
    )
  })

  it('treats an unterminated block comment as running to the end', () => {
    const tail = '/* never closed'
    expect(stripComments(`const a = 1\n${tail}`)).toBe(`const a = 1\n${' '.repeat(tail.length)}`)
  })
})

describe('directTempDirCalls', () => {
  it('counts the calls outside comments, in both spellings', () => {
    const source = sourceOf(
      [
        "const a = await fsp.{M}(path.join(os.tmpdir(), 'ea-img-'))",
        'const b = {M}Sync(join(tmpdir(), PREFIX))',
        '// const c = {M}Sync(join(tmpdir(), noted))',
        '/* await {M}(x) */',
      ].join('\n'),
    )
    expect(directTempDirCalls(source)).toBe(2)
  })

  it('is zero for a file that only mentions it in comments', () => {
    const source = sourceOf(
      [
        '// - 测试日志文件用 {M}Sync + writeFileSync 写入,rmSync 清理',
        '// 不能在这里调 fs.{M}Sync(hoisted 阶段对 fs 的可访问性视环境而定),',
        'const writeLog = (dir: string) => dir',
      ].join('\n'),
    )
    expect(directTempDirCalls(source)).toBe(0)
  })

  it('still counts the pattern written inside a string or a regex — it only reads text', () => {
    expect(directTempDirCalls(sourceOf("const fixture = \"const dir = {M}Sync(join(tmpdir(), 'x-'))\""))).toBe(1)
    expect(directTempDirCalls('const noCalls = 1')).toBe(0)
  })
})

describe('directTmpdirRefs（batch 220：直接引用系统临时目录的写法，不限于 mkdtemp）', () => {
  // 夹具里不直接写出那个调用的样子:用 {T} 占位
  const withTmp = (fixture: string): string => fixture.replaceAll('{T}', ['tm', 'p', 'dir'].join(''))

  it('counts every reference outside comments, with or without the os. prefix', () => {
    const source = withTmp([
      "const a = path.join(os.{T}(), 'fixed-name')",
      'const b = join({T}(), `ts-${Date.now()}`)',
      '// const c = os.{T}()',
      '/* await fsp.mk(() => join(os.{T}(), "x")) */',
      "import { tmpdir } from 'node:os'",
    ].join('\n'))
    expect(directTmpdirRefs(source)).toBe(2)
  })

  it('does not match the helpers (different casing) or a longer identifier', () => {
    expect(directTmpdirRefs('const a = fileTmpDir()\nconst b = join(fileTmpDir(), "x")\nconst c = myTmpDirCall()')).toBe(0)
  })
})
