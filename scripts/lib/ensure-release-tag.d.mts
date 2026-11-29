// scripts/lib/ensure-release-tag.mjs 的类型声明。
// 这个库被 tests/main/ensure-release-tag.test.ts import(tsc 不检查 tests/,这里是为了编辑器与以后的 src 用例)。
// 库里新增导出而这里没跟上时,用到的对方会报「没有这个导出」—— 以库为准,在这里补上。

/** 已有 tag 的 ref:objectSha 是 ref 指向的对象(带注释的 tag 是 tag 对象),commitSha 是它指向的提交。 */
export type ExistingTag = {
  objectSha: string
  commitSha: string
}

/** 打 tag 的身份。 */
export const BOT_IDENTITY: { readonly name: string; readonly email: string }

/**
 * `git ls-remote` 的输出(每行「对象<TAB>引用名」,只查了这一个 tag 的两种写法)里,
 * 这个 tag 有没有、指向哪个提交。没有就返回 null。
 */
export function parseLsRemote(output: string): ExistingTag | null

/** 没有 tag → 'create';有且指向这次构建的提交 → 'exists';指向别的提交 → 抛错。 */
export function decideTag(options: { existing: ExistingTag | null; buildSha: string; tag: string }): 'create' | 'exists'

export type GitRunner = (args: string[], cwd: string) => Promise<string>

/**
 * 远端上没有这个 tag 就在 HEAD(这次构建的提交)上打带注释的 tag 并推送;已有则必须指向同一个提交。
 * 在 publish 任务的检出目录里跑:深度 1 的浅克隆也行。
 */
export function ensureReleaseTag(options: {
  cwd: string
  tag: string
  git?: GitRunner
  identity?: { name: string; email: string }
}): Promise<{ action: 'create' | 'exists'; commitSha: string }>
