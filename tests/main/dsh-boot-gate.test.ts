// =============================================================
// batch 221 — 打包产物的 dsh 启动门禁的入口(scripts/lib/dsh-boot-gate.mjs)
//
// 缺陷形态:verify:dsh --dist 只跑 dsh --version 与原生插件加载;「显示层必去」的瘦身动的是
// web 宿主与 sdk profile 真正用到的包,版本号对、插件能加载都证明不了面板起得来。
// 启动门禁本体是 tests/main/dsh-dist-boot.test.ts(默认跳过),这里只负责把命令行参数变成
// 它要的 EA_DSH_DIST:产物目录先变成绝对路径(子进程的 cwd 各不相同,相对路径拉不起随包 Node),
// 缺什么文件直接说清楚,不让用例以「跳过」收场 —— 跳过等于没验。
// =============================================================

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOOT_GATE_REQUIRED, bootGateDist } from '../../scripts/lib/dsh-boot-gate.mjs'
import { tempDir } from './helpers/temp-dir'

/** 造一个「什么都有」的产物目录(只建空文件:这里查的只是在不在) */
function fakeDist(): string {
  const dist = tempDir('ea-boot-gate-')
  for (const rel of BOOT_GATE_REQUIRED) {
    const full = join(dist, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, '')
  }
  return dist
}

describe('bootGateDist', () => {
  it('没有给目录 → 用法提示,不是跳过', () => {
    expect(bootGateDist([])).toEqual({ ok: false, error: expect.stringContaining('verify:dsh:boot --') })
    expect(bootGateDist(['--', '']).ok).toBe(false)
  })

  it('相对路径按给定的工作目录变成绝对路径;`--` 之后的第一个参数就是产物目录', () => {
    const dist = fakeDist()
    // 不拿 relative(cwd, dist) 造相对路径:临时目录和仓库可能不在同一个盘上(GitHub 的 Windows runner 是
    // D: 与 C:),跨盘时 relative() 给回的是绝对路径。相对路径按「产物所在目录」写,再把那个目录当工作目录传进去
    expect(basename(dist)).not.toContain(':')
    expect(bootGateDist(['--', basename(dist)], { cwd: dirname(dist) })).toEqual({ ok: true, dist: resolve(dist) })
  })

  it('不给工作目录就按当前工作目录解析(命令行的默认行为)', () => {
    // 不依赖机器的盘符布局:拿报错里的绝对路径核对,不要求临时目录与仓库同盘
    const result = bootGateDist(['ea-no-such-dist'])
    expect(result.ok).toBe(false)
    expect(result.error).toContain(`产物不完整(${join(process.cwd(), 'ea-no-such-dist')})`)
  })

  it('产物不完整 → 点名缺的文件(相对产物目录),而不是让用例跳过', () => {
    const result = bootGateDist([tempDir('ea-boot-gate-empty-')])
    expect(result.ok).toBe(false)
    expect(result.error).toContain('产物不完整')
    for (const rel of BOOT_GATE_REQUIRED) expect(result.error).toContain(rel)
  })
})
