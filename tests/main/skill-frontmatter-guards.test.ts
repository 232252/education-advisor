// batch 117 — 技能服务两处缺陷
// ①extractDescription 只取行内值,标准 SKILL.md 的 description: > / |
//   折叠写法被解析成 '>'/'|' 垃圾字符注入 system prompt;
// ②validateSkillName 不拒 Windows 保留设备名 NUL/CON/COM1,
//   writeFileSync('NUL.md') 写入设备被丢弃,假成功但目录无文件。

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `skill-fm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return tmpDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))

const { skillService } = await import('../../src/main/services/skill-service')

describe('skillService — frontmatter 块标量描述', () => {
  beforeAll(async () => {
    await fsp.mkdir(tmpDir, { recursive: true })
  })

  afterAll(async () => {
    try {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    vi.restoreAllMocks()
  })

  it('description: > 折叠写法取真实描述(缺陷形态: 描述变成 ">")', async () => {
    const content = '---\nname: 块标量\ndescription: >\n  这是折叠写法的真实描述\n---\n\n# 正文\n'
    const r = await skillService.saveSkill('块标量技能', content)
    expect(r.success).toBe(true)
    const skill = skillService.getSkill('块标量技能')
    expect(skill?.description).toContain('真实描述')
    expect(skill?.description).not.toBe('>')
  })

  it('description: | literal 写法同样取真实描述', async () => {
    const content = '---\nname: 竖线\ndescription: |\n  竖线写法的描述文本\n---\n'
    const r = await skillService.saveSkill('竖线技能', content)
    expect(r.success).toBe(true)
    expect(skillService.getSkill('竖线技能')?.description).toContain('描述文本')
  })

  it('单行内联描述行为不变(回归锚)', async () => {
    const content = '---\nname: 内联\ndescription: 内联描述照常\n---\n'
    const r = await skillService.saveSkill('内联技能', content)
    expect(r.success).toBe(true)
    expect(skillService.getSkill('内联技能')?.description).toBe('内联描述照常')
  })
})

describe('skillService — Windows 保留设备名', () => {
  it.each(['NUL', 'CON', 'PRN', 'AUX', 'COM1', 'LPT9', 'nul'])(
    'saveSkill(%s) 拒绝(缺陷形态: 写设备假成功)',
    async (name) => {
      const r = await skillService.saveSkill(name, '---\ndescription: x\n---\n')
      expect(r.success).toBe(false)
    },
  )

  it('正常名称不受影响(回归锚: CONAN/COM10 非保留名)', async () => {
    const r = await skillService.saveSkill('CONAN技能', '---\ndescription: 合法\n---\n')
    expect(r.success).toBe(true)
  })
})