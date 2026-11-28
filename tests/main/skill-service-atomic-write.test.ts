// =============================================================
// batch 188 — 保存技能必须原子写(不能先截断教师自己写的 .md)
//
// 缺陷:skillService.saveSkill 用 fs.writeFileSync 覆盖 userSkills/<name>.md。
// writeFileSync 是"先截断再写":写到一半失败/进程崩溃 → 技能文件变半份,
// 而技能列表仍显示该技能存在(读到的却是被截断的内容),教师无从发现。
//
// 契约:保存走 atomicWriteSync;写失败时返回 success:false,原有技能内容不变。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  writes: [] as Array<[string, string]>,
  failNext: false,
  reset() {
    mocks.writes = []
    mocks.failNext = false
  },
}))

vi.mock('electron', () => ({
  app: { getPath: () => `${fileTmpDir()}/skill-service-test-userData`, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
// 真实落盘 + 记录调用,便于断言"走的是原子写"与失败时旧内容保留
vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...actual,
    atomicWriteSync: (file: string, data: string | Buffer, opts?: unknown) => {
      mocks.writes.push([file, String(data)])
      if (mocks.failNext) throw new Error('ENOSPC: no space left on device')
      return actual.atomicWriteSync(file, data, opts as never)
    },
  }
})

const userSkillsDir = path.join(fileTmpDir(), `skill-service-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => ({ userSkillsDir }),
  resolveResourceDir: () => userSkillsDir,
}))

const { skillService } = await import('../../src/main/services/skill-service')

beforeAll(() => {
  mkdirSync(userSkillsDir, { recursive: true })
})
afterAll(() => {
  rmSync(userSkillsDir, { recursive: true, force: true })
})
beforeEach(() => {
  mocks.reset()
})

describe('skillService.saveSkill — 原子写契约', () => {
  it('保存走 atomicWriteSync(不再直接 writeFileSync 截断)', () => {
    const r = skillService.saveSkill('atomic-skill', '# 技能内容\n')
    expect(r.success).toBe(true)
    expect(mocks.writes).toHaveLength(1)
    expect(mocks.writes[0]?.[0]).toBe(path.join(userSkillsDir, 'atomic-skill.md'))
    expect(readFileSync(path.join(userSkillsDir, 'atomic-skill.md'), 'utf-8')).toBe('# 技能内容\n')
  })

  it('写失败:返回 success:false 且原有内容保持原样(不谎报、不毁原文)', () => {
    const file = path.join(userSkillsDir, 'kept-skill.md')
    writeFileSync(file, '# 原内容\n', 'utf-8')
    mocks.failNext = true

    const r = skillService.saveSkill('kept-skill', '# 新内容\n')
    expect(r.success).toBe(false)
    expect(String(r.error ?? '')).toContain('ENOSPC')
    // 关键:原技能内容未被截断
    expect(readFileSync(file, 'utf-8')).toBe('# 原内容\n')
  })
})
