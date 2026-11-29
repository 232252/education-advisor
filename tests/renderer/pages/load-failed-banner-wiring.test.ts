// =============================================================
// batch 255 — 「N 项数据加载失败」条在三个页面上的接线(源码级)
//
// LoadFailedBanner 是共用件;hook 把 errors 记下来了,页面得读它才看得见。班级成绩分析的
// ClassGradesTab 有 470 行、带图表,整页渲染用例代价高,接线用源码断言钉住。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel: string) =>
  fs.readFileSync(path.join(__dirname, '../../../src/renderer/pages', rel), 'utf8')

describe('LoadFailedBanner 接线', () => {
  it('DashboardPage:失败条走共用件,合并默认视图与成绩视图的 errors', () => {
    const src = read('Dashboard/DashboardPage.tsx')
    expect(src).toContain('<LoadFailedBanner errors={allErrors} onRetry={handleRefresh} />')
    expect(src).not.toContain('failedCount')
  })

  it('AcademicsPage:初始加载的 errors 画成失败条', () => {
    const src = read('Academics/AcademicsPage.tsx')
    expect(src).toContain('<LoadFailedBanner errors={initialErrors} onRetry={reload} />')
  })

  it('ClassGradesTab:读 errors;考试列表拉失败时给失败条而不是「去建考试」', () => {
    const src = read('Classes/components/ClassGradesTab.tsx')
    expect(src).toContain('<LoadFailedBanner errors={errors} onRetry={reload} />')
    expect(src).toMatch(/if \(errors\.exams\) \{\s*return <LoadFailedBanner/)
  })
})
