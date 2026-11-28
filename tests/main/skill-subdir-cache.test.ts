// =============================================================
// batch 99 — 技能缓存签名只看顶层目录 mtime+文件数
// 子目录 SKILL.md 被外部编辑(编辑器/git 同步,saveSkill 禁 '/'
// 无法触达子目录)不改变顶层判定 → listSkills 恒返回旧内容,
// agent 持续用旧技能。顶层 .md 同理(内容改写不改目录 mtime)。
// 契约: 技能文件内容变化后 listSkills 反映新内容;未变时仍走缓存。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `skill-subdir-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir },
}))

await fsp.mkdir(tmpDir, { recursive: true })

const { skillService } = await import('../../src/main/services/skill-service')
const { getAppPaths } = await import('../../src/main/services/paths')

const userDir = getAppPaths().userSkillsDir

beforeAll(async () => {
  await fsp.mkdir(path.join(userDir, 'sub-skill'), { recursive: true })
  await fsp.writeFile(
    path.join(userDir, 'sub-skill', 'SKILL.md'),
    '---\ndescription: 旧描述\n---\n旧正文',
    'utf-8',
  )
  await fsp.writeFile(path.join(userDir, 'flat.md'), '---\ndescription: 旧平铺\n---\n旧', 'utf-8')
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('skill 缓存 — 内容变更失效', () => {
  it('子目录 SKILL.md 外部编辑后 listSkills 反映新内容', async () => {
    const first = skillService.listSkills().find((s) => s.name === 'sub-skill')
    expect(first?.description).toBe('旧描述')
    await fsp.writeFile(
      path.join(userDir, 'sub-skill', 'SKILL.md'),
      '---\ndescription: 新描述\n---\n新正文',
      'utf-8',
    )
    const second = skillService.listSkills().find((s) => s.name === 'sub-skill')
    expect(second?.description).toBe('新描述')
    expect(second?.content).toContain('新正文')
  })

  it('顶层 .md 内容改写同样失效', async () => {
    expect(skillService.listSkills().find((s) => s.name === 'flat')?.description).toBe('旧平铺')
    await fsp.writeFile(path.join(userDir, 'flat.md'), '---\ndescription: 新平铺\n---\n新', 'utf-8')
    expect(skillService.listSkills().find((s) => s.name === 'flat')?.description).toBe('新平铺')
  })

  it('内容未变时仍走缓存(回归锚: 同引用)', () => {
    const a = skillService.listSkills()
    const b = skillService.listSkills()
    expect(b).toBe(a)
  })
})
