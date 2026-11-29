// scripts/lib/startup-lazy-externals.mjs 的类型声明。
// 这个库被 tests/main/startup-lazy-externals.test.ts import(tsc 不检查 tests/,这里是为了编辑器与以后的 src 用例)。
// 库里新增导出而这里没跟上时,用到的对方会报「没有这个导出」—— 以库为准,在这里补上。

/** 只在个别功能里用到、不许在 src/main 模块顶层加载的外部包。 */
export const LAZY_EXTERNALS: readonly string[]

/**
 * 一份源码(先去注释)对包 `name` 的「模块顶层加载」有哪几种:
 * 'import'(顶层静态 import / export … from)、'bare'(顶层副作用 import)、'load'(顶层变量接住加载调用)。
 */
export function topLevelLoadKinds(source: string, name: string): Array<'import' | 'bare' | 'load'>
