// scripts/lib/test-temp-hygiene.mjs 的类型声明。
// 这个库被测试门禁 import(tsc 不检查 tests/,这里是为了编辑器与以后的 src 用例)。
// 库里新增导出而这里没跟上时,用到的对方会报「没有这个导出」—— 以库为准,在这里补上。

/** 去掉注释(行注释换成换行、块注释换成等长的空格),字符串里的内容原样保留。 */
export function stripComments(source: string): string
/** 注释之外,直接建临时目录的调用个数。 */
export function directTempDirCalls(source: string): number
/** 注释之外,直接引用系统临时目录的个数(`os.tmpdir()` 与裸的 `tmpdir()` 都算)。 */
export function directTmpdirRefs(source: string): number
/** root 下 tests/ 与 src/ 里的全部测试文件(正斜杠相对路径,按字典序)。 */
export function listTestFiles(root: string): string[]
