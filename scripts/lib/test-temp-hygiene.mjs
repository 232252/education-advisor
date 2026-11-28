// =============================================================
// 测试临时目录卫生(batch208):门禁与泄漏报告共用的一点源码扫描与文件枚举。
//
//   - stripComments(source):去掉 // 与 /* */ 注释;字符串、模板字符串里的内容原样保留,
//     换行全部保留(注释里的换行也留成空行,行号不变);
//   - directTempDirCalls(source):注释之外直接建临时目录(mkdtemp / mkdtempSync)的调用个数;
//   - directTmpdirRefs(source):注释之外直接引用系统临时目录(os.tmpdir() / tmpdir())的个数;
//   - listTestFiles(root):tests/ 与 src/ 下的全部测试文件。
//
// 只认文本,不做语法分析。已知局限:正则字面量里出现引号(如 /'([^']*)'/)会让它把后面的
// 内容当成字符串 —— 那个文件里再往后的注释不会被去掉。后果只是门禁对那一个文件多说或少说
// 一次,门禁会点名文件,按提示处理即可。
// =============================================================

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const CALL = /mkdtemp(?:Sync)?\(/g

export function stripComments(source) {
  let out = ''
  let quote = null
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\') {
        out += next ?? ''
        i += 1
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end < 0 ? source.length : end + 2
      out += source.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop - 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    out += ch
  }
  return out
}

/** 注释之外,直接建临时目录的调用个数。 */
export function directTempDirCalls(source) {
  return [...stripComments(source).matchAll(CALL)].length
}

const TMPDIR_REF = /(?<![\w$])tmpdir\(\)/g

/**
 * 注释之外,直接引用系统临时目录的个数(`os.tmpdir()` 与裸的 `tmpdir()` 都算;助手 fileTmpDir() 大小写不同,不算)。
 * batch220:门禁此前只查 mkdtemp,而 `path.join(os.tmpdir(), '固定名')`、时间戳拼的路径、electron mock 指到
 * 临时目录根这些写法都不走 mkdtemp —— 实测零残留(自己会清),但固定名字的在并行跑的文件之间共用、
 * 两轮测试之间隔着上一轮留下的文件,而且没有任何东西拦着新写法。
 */
export function directTmpdirRefs(source) {
  return [...stripComments(source).matchAll(TMPDIR_REF)].length
}

const isTestFile = (file) => /\.(test|spec)\.(ts|tsx|mjs)$/.test(file) || /__tests__\/[^/]+\.(ts|tsx|mjs)$/.test(file)

/** root 下 tests/ 与 src/ 里的全部测试文件(正斜杠相对路径,按字典序)。 */
export function listTestFiles(root) {
  const out = []
  const walk = (dir, rel) => {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      const full = join(dir, name)
      const posix = `${rel}/${name}`
      if (statSync(full).isDirectory()) walk(full, posix)
      else if (isTestFile(posix)) out.push(posix)
    }
  }
  for (const top of ['tests', 'src']) walk(join(root, top), top)
  return out.sort()
}
