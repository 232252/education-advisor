// =============================================================
// scripts/lib/repo-notices — 仓库自有代码里「派生自第三方」的许可文本
// =============================================================
// node_modules 里的 LICENSE 由 after-pack-trim 扫包聚合进 resources/
// THIRD-PARTY-NOTICES.txt。但仓库自己提交的、从上游项目移植/改写而来的代码
// (不是 npm 包)没有对应的包内 LICENSE 可扫 —— Apache-2.0 这类许可要求随分发
// 包附上许可全文与归属声明,否则教师拿到的安装包里就缺了这一份。
//
// 这里登记这些「仓库内来源」:afterPack 把它们一并聚合进同一个文件。
// 每项都钉住上游许可文本的 sha256:文件丢失或被改动 → 打包直接失败,
// 不许静默漏发;上游换了许可文本也会在这里被发现,而不是悄悄带旧文本出门。
// 归属说明(哪些文件、改了什么)写在 THIRD-PARTY-NOTICES.md。

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const REPO_DERIVED_WORKS = Object.freeze([
  Object.freeze({
    id: 'QwenPaw',
    license: 'Apache-2.0',
    upstream: 'https://github.com/agentscope-ai/QwenPaw',
    /** 上游 LICENSE 的逐字副本(仓库根相对路径;.gitattributes 对 LICENSE 强制 LF) */
    file: 'THIRD-PARTY-LICENSES/QwenPaw/LICENSE',
    sha256: '5906ce05514e804061d128a8b8cfb2c4743b62c934fa580f795fffd1efe96c49',
  }),
  Object.freeze({
    id: 'Go remote-access dependencies',
    license: 'MIT/BSD-3-Clause/Apache-2.0',
    upstream: 'https://github.com/coder/websocket (full module list in THIRD-PARTY-NOTICES.md)',
    /** server/go.mod 锁定依赖的上游许可证汇总(行尾空白归一化);依赖变更时重新生成并核对哈希 */
    file: 'THIRD-PARTY-LICENSES/go/REMOTE_ACCESS_LICENSES.txt',
    sha256: '938ab1dc078d48fc643ef54c8a2d8718cf29ba212839b0107db5dbdccf3dd854',
  }),
])

/**
 * 读取仓库内派生作品的许可文本。
 * @param {string} root 仓库根(after-pack-trim 从 scripts/ 解析出来的 ROOT)
 * @returns {Array<{ source: string, content: string }>} 供聚合的条目
 * @throws 文件缺失 / sha256 不符 —— 这是合规文本,不允许"尽力而为"
 */
export function collectRepoNotices(root) {
  const out = []
  for (const work of REPO_DERIVED_WORKS) {
    const path = join(root, work.file)
    let content
    try {
      content = readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
    } catch (err) {
      throw new Error(`[repo-notices] 缺少 ${work.id} 的许可文本 ${work.file}: ${err.message}`)
    }
    const actual = createHash('sha256').update(content, 'utf8').digest('hex')
    if (actual !== work.sha256) {
      throw new Error(
        `[repo-notices] ${work.id} 的许可文本与登记的 sha256 不符(${work.file}):` +
          ` 期望 ${work.sha256},实际 ${actual}。若上游换过许可,请核对后同步更新登记值与 THIRD-PARTY-NOTICES.md。`,
      )
    }
    out.push({ source: `${work.id} (${work.license}) — 仓库内移植代码的归属许可,源自 ${work.upstream}`, content })
  }
  return out
}
