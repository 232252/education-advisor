// =============================================================
// 远端上还指向「主线历史之外」提交的 ref(batch209)
//
// 背景:主线历史在 2026-09 改写过,但改写只动了主线——远端上在此之前打的 tag 仍钉在旧提交上。
// 本库只做「盘点与分类」,可测;取数(git)与扫描(隐私门禁)在 scripts/privacy-stale-refs.mjs 里。
//
// 契约:
//   - parseLsRemote(text):`git ls-remote` 的输出 → 条目;带注释的 tag 有两行(对象与 ^{} 剥壳),
//     以剥壳后的提交为准;
//   - staleRefs(entries, isContained):按「提交是否在主线的可达历史里」把 ref 分成
//     tag / 分支 两组;tag 默认放过 archive/*(留档用,内容是改写后的)。
//     分支不参与判定:开发分支、dependabot 分支本来就还没并进主线。
// =============================================================

/** `git ls-remote` 的输出 → [{ ref, sha }];注释 tag 的 ^{} 行用来替换成它指向的提交。 */
export function parseLsRemote(text) {
  const byRef = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    const [sha, ref] = line.split(/\s+/)
    if (!sha || !ref) continue
    if (ref.endsWith('^{}')) {
      const base = ref.slice(0, -3)
      if (byRef.has(base)) byRef.get(base).sha = sha
      continue
    }
    if (!byRef.has(ref)) byRef.set(ref, { ref, sha })
  }
  return [...byRef.values()]
}

const shortTag = (ref) => ref.replace(/^refs\/tags\//, '')
const shortHead = (ref) => ref.replace(/^refs\/heads\//, '')

/**
 * entries:parseLsRemote 的结果;isContained(sha) → 该提交是否在主线历史里。
 * 返回 { tags, branches },各为 [{ name, sha }],只含「主线之外」的。
 */
export function staleRefs(entries, isContained, { allowTag = (name) => name.startsWith('archive/') } = {}) {
  const tags = []
  const branches = []
  for (const entry of entries) {
    if (isContained(entry.sha)) continue
    if (entry.ref.startsWith('refs/tags/')) {
      const name = shortTag(entry.ref)
      if (!allowTag(name)) tags.push({ name, sha: entry.sha })
    } else if (entry.ref.startsWith('refs/heads/')) {
      const name = shortHead(entry.ref)
      if (name !== 'HEAD' && name !== 'main') branches.push({ name, sha: entry.sha })
    }
  }
  return { tags, branches }
}
