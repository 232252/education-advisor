// =============================================================
// batch 209 — 远端上指向主线历史之外的 ref(scripts/lib/privacy-stale-refs.mjs)
//
// 缺陷形态:主线历史改写过,但改写只动了主线——远端上在此之前打的 tag 仍钉在旧提交上,
// 此前没有任何地方盘过这件事。
//
// 契约:
//   - parseLsRemote 把带注释的 tag 两行并成一条,以剥壳后的提交为准;
//   - staleRefs 只挑「提交不在主线历史里」的 ref:tag 默认放过 archive/*(留档,改写之后才建),
//     分支单独列出且不含 main / HEAD(开发分支、dependabot 分支本来就还没并进主线)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseLsRemote, staleRefs } from '../../scripts/lib/privacy-stale-refs.mjs'

describe('parseLsRemote', () => {
  it('merges the peeled line of an annotated tag into one entry', () => {
    const text = [
      'aaaa1111\trefs/heads/main',
      'bbbb2222\trefs/tags/v3.3.3',
      'cccc3333\trefs/tags/v3.3.3^{}',
      'dddd4444\trefs/tags/v0.2.0',
      '',
    ].join('\n')
    expect(parseLsRemote(text)).toEqual([
      { ref: 'refs/heads/main', sha: 'aaaa1111' },
      { ref: 'refs/tags/v3.3.3', sha: 'cccc3333' },
      { ref: 'refs/tags/v0.2.0', sha: 'dddd4444' },
    ])
  })

  it('ignores blank and malformed lines, and a peeled line whose base never appeared', () => {
    expect(parseLsRemote('\n\nonlyonecolumn\nffff\trefs/tags/x^{}\n')).toEqual([])
    expect(parseLsRemote('aaaa\trefs/heads/develop\r\nbbbb\trefs/heads/feature\r\n')).toHaveLength(2)
  })
})

describe('staleRefs', () => {
  const entries = parseLsRemote(
      [
        'aaaa1111\trefs/heads/main',
        'bbbb2222\trefs/heads/cursor/work',
        'cccc3333\trefs/tags/v3.3.3',
        'dddd4444\trefs/tags/v3.3.3^{}',
        'eeee5555\trefs/tags/v0.2.0',
        'ffff6666\trefs/tags/archive/old-branch',
      ].join('\n'),
  )
  // 只有 main 与 v3.3.3 的提交在主线历史里
  const contained = new Set(['aaaa1111', 'dddd4444'])

  it('keeps only refs whose commit is outside the mainline, split into tags and branches', () => {
    expect(staleRefs(entries, (sha) => contained.has(sha))).toEqual({
      tags: [{ name: 'v0.2.0', sha: 'eeee5555' }],
      branches: [{ name: 'cursor/work', sha: 'bbbb2222' }],
    })
  })

  it('lets archive tags through by default, and can be told not to', () => {
    const isContained = (sha: string) => contained.has(sha)
    expect(staleRefs(entries, isContained).tags.map((tag) => tag.name)).toEqual(['v0.2.0'])
    expect(staleRefs(entries, isContained, { allowTag: () => false }).tags.map((tag) => tag.name)).toEqual([
      'v0.2.0',
      'archive/old-branch',
    ])
  })

  it('is empty when every commit is on the mainline', () => {
    expect(staleRefs(entries, () => true)).toEqual({ tags: [], branches: [] })
  })
})
