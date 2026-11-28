// =============================================================
// batch 187 — atomicWriteSync(dsh 配置/patch 类同步落盘)
//
// 背景:profile patch / cordis patch / AGENTS.md / 技能挂载这些文件由 dsh 子进程
// 在启动时读取。原实现用 writeFileSync 直接覆盖:写到一半崩溃/被杀失去电力会
// 留下半份 YAML/MD,下次启动 dsh 解析失败 → AI 功能整体不可用且报错难懂。
//
// 契约:
//   1) 写入后内容完整,旧文件被整体替换(不是先截断再写);
//   2) 不残留 .tmp.<pid> 文件;
//   3) 替换失败(如目标路径是目录)时抛错,且**原文件不被破坏**;
//   4) 接受 'utf8' 这类历史第三参(与 writeFileSync 调用点兼容)与 mode 选项。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { atomicWriteSync } from '../../src/main/utils/atomic-write'

const root = path.join(
  fileTmpDir(),
  `atomic-sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

beforeAll(() => {
  mkdirSync(root, { recursive: true })
})
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('atomicWriteSync', () => {
  it('新建文件:内容完整、无 tmp 残留', () => {
    const p = path.join(root, 'new.yml')
    atomicWriteSync(p, 'a: 1\n')
    expect(readFileSync(p, 'utf-8')).toBe('a: 1\n')
    expect(readdirSync(root).filter((n) => n.includes('.tmp.'))).toEqual([])
  })

  it('覆盖已有文件:整体替换(内容为新值)', () => {
    const p = path.join(root, 'patch.yml')
    writeFileSync(p, 'old: true\n', 'utf-8')
    atomicWriteSync(p, 'new: false\n')
    expect(readFileSync(p, 'utf-8')).toBe('new: false\n')
  })

  it('父目录不存在时自动创建(与 writeFileSync 调用点原有约定一致)', () => {
    const p = path.join(root, 'nested', 'deep', 'AGENTS.md')
    atomicWriteSync(p, '# agents\n')
    expect(readFileSync(p, 'utf-8')).toBe('# agents\n')
  })

  it('接受历史第三参 utf8(与既有 writeFileSync(p, data, "utf8") 调用点兼容)', () => {
    const p = path.join(root, 'legacy.txt')
    atomicWriteSync(p, '文本', 'utf8')
    expect(readFileSync(p, 'utf-8')).toBe('文本')
  })

  it('mode 选项生效(敏感文件的 0600 不被默认为 0644)', () => {
    if (process.platform === 'win32') return // Windows 不呈现 POSIX mode
    const p = path.join(root, 'secret.key')
    atomicWriteSync(p, 'key', { mode: 0o600 })
    expect(statSync(p).mode & 0o777).toBe(0o600)
  })

  it('替换失败(目标是目录)时抛错,原文件不被破坏、tmp 被清理', () => {
    const p = path.join(root, 'target.yml')
    writeFileSync(p, 'keep-me\n', 'utf-8')
    // 造一个与临时目标同名的目录? rename 失败的最稳注入:把父目录设为只读不可行
    // (跨平台差异),这里用"目标路径是已存在目录"验证 renameSync 抛错路径。
    const dirAsTarget = path.join(root, 'dir-target')
    mkdirSync(dirAsTarget)
    expect(() => atomicWriteSync(dirAsTarget, 'x')).toThrow()
    // 原文件不受影响
    expect(readFileSync(p, 'utf-8')).toBe('keep-me\n')
    // 没有残留 tmp(在父目录下)
    expect(readdirSync(root).filter((n) => n.includes('.tmp.'))).toEqual([])
    expect(existsSync(path.join(root, 'target.yml'))).toBe(true)
  })
})
