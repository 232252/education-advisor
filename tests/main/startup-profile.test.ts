// =============================================================
// batch 242 — 主进程启动剖析的判定(scripts/lib/startup-profile.mjs)
//
// 起真应用量出来的报告由 judgeStartupProfile 下结论:入口包加载了多久、名单上的包有没有在启动时被加载。
// 起应用本身只能在本机做(npm run startup:profile);这里盯的是判定规则。
// =============================================================

import { describe, expect, it } from 'vitest'
import type { StartupLoadRow, StartupReport } from '../../scripts/lib/startup-profile.mjs'
import { judgeStartupProfile } from '../../scripts/lib/startup-profile.mjs'

const FORBIDDEN = ['selfsigned', '@larksuiteoapi/node-sdk', 'xlsx']
const report = (packages: string[], entryLoads: StartupLoadRow[] = [{ request: 'C:/app/dist/main/index.cjs', ms: 412.3, at: 3 }]): StartupReport => ({
  node: 'v24.22.3',
  electron: '45.5.0',
  elapsedMs: 15000,
  entryLoads,
  outermostLoads: 3,
  topLevelMs: 450,
  packages,
})

describe('judgeStartupProfile — 读启动报告下结论', () => {
  it('名单上的包都没加载:没有问题,入口包耗时取量到的那个', () => {
    const verdict = judgeStartupProfile(report(['electron-updater', 'better-sqlite3', 'yaml']), { forbidden: FORBIDDEN })
    expect(verdict.problems).toEqual([])
    expect(verdict.entryMs).toBe(412.3)
  })

  it('名单上的包在启动时被加载了:逐个点名', () => {
    const verdict = judgeStartupProfile(
      report(['electron-updater', 'xlsx', '@peculiar/x509', 'selfsigned']),
      { forbidden: FORBIDDEN },
    )
    expect(verdict.problems).toEqual(['主进程启动时加载了 selfsigned(只该在用到时加载)', '主进程启动时加载了 xlsx(只该在用到时加载)'])
  })

  it('带 scope 的包按包名前缀算:加载了它的子路径也算', () => {
    const verdict = judgeStartupProfile(report(['@larksuiteoapi/node-sdk/dist/client']), { forbidden: FORBIDDEN })
    expect(verdict.problems).toEqual(['主进程启动时加载了 @larksuiteoapi/node-sdk(只该在用到时加载)'])
  })

  it('名单为空(只看报告):加载了什么都不算问题', () => {
    expect(judgeStartupProfile(report(['xlsx', 'selfsigned']), { forbidden: [] }).problems).toEqual([])
  })

  it('没有报告(预加载脚本没挂上)或没量到入口:如实说出来,不假装通过', () => {
    expect(judgeStartupProfile(null, { forbidden: [] })).toEqual({
      entryMs: null,
      problems: ['没有启动报告(预加载脚本没跑起来?)'],
    })
    const verdict = judgeStartupProfile(report([], []), { forbidden: [] })
    expect(verdict.entryMs).toBeNull()
    expect(verdict.problems).toEqual([])
  })
})
