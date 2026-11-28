// =============================================================
// batch 155 — scripts/test-contract-drift.mjs 冒烟测试
//
// 该脚本用 git 历史给"测试停更后被测源码改过多次"的测试排序,用于人工巡检
// 陈旧契约。它本身也在 CI 里被 npm 依赖,坏了不该静默 —— 这里锁两个最小契约:
//   1. 默认模式必须成功退出(纯巡检,不阻塞);
//   2. 输出包含统计与用法说明(便于日志里确认真的跑了)。
// --check 模式属于发布前人工巡检,不在测试里断言(仓库历史深浅不同结果不同)。
// =============================================================

import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..', '..')
const SCRIPT = path.join(ROOT, 'scripts', 'test-contract-drift.mjs')

function run(args: string[] = []): { status: number; stdout: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    })
    return { status: 0, stdout }
  } catch (err) {
    const e = err as { status?: number; stdout?: string }
    return { status: e.status ?? 1, stdout: e.stdout ?? '' }
  }
}

describe('test-contract-drift 脚本', () => {
  it('默认模式成功退出并输出扫描统计', () => {
    const { status, stdout } = run()
    expect(status).toBe(0)
    expect(stdout).toContain('[test-contract-drift]')
    expect(stdout).toMatch(/扫描 \d+ 个含源码 import 的测试文件/)
  }, 180_000)

  it('--top 限制输出条数(不改变退出码)', () => {
    const { status, stdout } = run(['--min-commits', '9999', '--top', '5'])
    expect(status).toBe(0)
    // 阈值高到必然无命中时,只打印汇总行
    expect(stdout).toContain('[test-contract-drift]')
    expect(stdout).not.toContain('└ 最近改动:')
  }, 180_000)
})
