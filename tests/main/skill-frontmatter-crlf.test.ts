// =============================================================
// skill-service — frontmatter 必须兼容 CRLF(Windows 编辑器)
//
// 缺陷: /^---\n/ 不认 \r\n,Windows 编辑的 SKILL.md 描述退化为
// "description: xxx" 原文、tools 解析 undefined(按工具过滤失效)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(fileTmpDir(), `skill-crlf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return tmpDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
}))

// 目录必须在模块导入前存在(paths 迁移写标记文件)
await fsp.mkdir(tmpDir, { recursive: true })

const { skillService } = await import('../../src/main/services/skill-service')

afterAll(async () => {
  try {
    await fsp.rm(tmpDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

describe('skill frontmatter — CRLF 兼容', () => {
  it('CRLF frontmatter 的描述正常提取', () => {
    const content = '---\r\ndescription: 成绩录入助手\r\n---\r\n\r\n# 正文\r\n'
    expect(skillService.saveSkill('crlf-desc', content).success).toBe(true)
    const s = skillService.listSkills().find((x) => x.name === 'crlf-desc')
    expect(s?.description).toBe('成绩录入助手')
  })

  it('CRLF frontmatter 的 tools 内联列表正常解析', () => {
    const content = '---\r\ndescription: x\r\ntools: [eaa_add_event, eaa_revert_event]\r\n---\r\n正文'
    expect(skillService.saveSkill('crlf-tools', content).success).toBe(true)
    const s = skillService.listSkills().find((x) => x.name === 'crlf-tools')
    expect(s?.tools).toEqual(['eaa_add_event', 'eaa_revert_event'])
  })

  it('LF frontmatter 行为不变(不回归)', () => {
    const content = '---\ndescription: 正常描述\ntools: [eaa_list_students]\n---\n正文'
    expect(skillService.saveSkill('lf-ok', content).success).toBe(true)
    const s = skillService.listSkills().find((x) => x.name === 'lf-ok')
    expect(s?.description).toBe('正常描述')
    expect(s?.tools).toEqual(['eaa_list_students'])
  })
})