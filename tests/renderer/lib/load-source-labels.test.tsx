// =============================================================
// batch 260 — 「N 项数据加载失败」条里列的是教师看得懂的名字
//
// 缺陷形态:LoadFailedBanner 直接列 useMultiLoader 的 fetcher 名(stats / exams / classGrades…)——
// 那是代码里的标识符,教师看到「2 项数据加载失败: exams, config」不知道是哪两样。
// 契约:
//   - loadSourceLabel(key):查表给名字;查不到原样返回 key(新增一份数据时忘了配文案,条不会红、也不会空);
//   - 表覆盖三个页面四个 hook 用到的全部 fetcher 名(从源码里扫出来对一遍);
//   - 失败条用它来显示。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LoadFailedBanner } from '../../../src/renderer/components/LoadFailedBanner'
import { loadSourceLabel } from '../../../src/renderer/lib/load-source-labels'

const HOOKS = [
  'Dashboard/hooks/useDashboardData.ts',
  'Dashboard/hooks/useDashboardAcademicData.ts',
  'Academics/hooks/useAcademicsData.ts',
  'Classes/hooks/useClassGradesAnalytics.ts',
]

/** 从 hook 源码里扫出 useMultiLoader({...}) 第一个参数(内联对象)的顶层键 */
function inlineFetcherKeys(source: string): string[] {
  const keys: string[] = []
  let from = 0
  for (;;) {
    const start = source.indexOf('useMultiLoader(', from)
    if (start < 0) break
    const argStart = start + 'useMultiLoader('.length
    from = argStart
    if (source.slice(argStart).match(/^\s*\{/)) {
      const open = source.indexOf('{', argStart)
      let depth = 0
      let end = open
      for (; end < source.length; end++) {
        if (source[end] === '{') depth++
        else if (source[end] === '}') {
          depth--
          if (depth === 0) break
        }
      }
      from = end
      let level = 0
      for (const line of source.slice(open + 1, end).split('\n')) {
        const text = line.trim()
        if (level === 0) {
          const match = /^(\w+):/.exec(text)
          if (match) keys.push(match[1])
        }
        for (const ch of line) {
          if (ch === '{' || ch === '(' || ch === '[') level++
          else if (ch === '}' || ch === ')' || ch === ']') level--
        }
      }
    }
  }
  return keys
}

describe('loadSourceLabel — 失败条里的名字', () => {
  it('三个页面四个 hook 用到的 fetcher 名都有名字(内联的从源码扫,经变量传的列在这里)', () => {
    const scanned = HOOKS.flatMap((hook) =>
      inlineFetcherKeys(readFileSync(join(import.meta.dirname, '../../../src/renderer/pages', hook), 'utf8')),
    )
    // useAcademicsData 把 fetchers 放在 useMemo 的变量里,扫不到;它的四个 key 列在这里
    const passedByVariable = ['students', 'classList', 'config', 'exams']
    const keys = [...new Set([...scanned, ...passedByVariable])]
    expect(keys.length).toBeGreaterThanOrEqual(15)
    const unnamed = keys.filter((key) => loadSourceLabel(key) === key)
    expect(unnamed, `这些 fetcher 名没有配文案: ${unnamed.join(' ')}`).toEqual([])
  })

  it('查不到的 key 原样返回,不炸也不空', () => {
    expect(loadSourceLabel('somethingNew')).toBe('somethingNew')
  })

  it('给出的是中文文案,不是标识符', () => {
    expect(loadSourceLabel('exams')).toBe('考试列表')
    expect(loadSourceLabel('classGrades')).toBe('班级成绩')
    expect(loadSourceLabel('tagData')).not.toBe('tagData')
  })
})

describe('LoadFailedBanner — 列名字不列标识符', () => {
  it('有文案的显示文案,没有的原样显示 key;重试照常', () => {
    const onRetry = vi.fn()
    render(
      <LoadFailedBanner
        errors={{ exams: new Error('x'), classGrades: new Error('y'), brandNew: new Error('z') }}
        onRetry={onRetry}
      />,
    )
    const banner = screen.getByRole('status')
    expect(banner.textContent).toContain('3 项数据加载失败')
    expect(banner.textContent).toContain('考试列表')
    expect(banner.textContent).toContain('班级成绩')
    expect(banner.textContent).toContain('brandNew')
    expect(banner.textContent).not.toContain('exams')
    fireEvent.click(screen.getByText('重试'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
