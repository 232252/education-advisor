// =============================================================
// batch 105 — getConfig 损坏/畸形静默回退默认(异于 listExams 拒覆写口径)
// 自定义满分 100 损坏后按默认 150 校验并回填 fullMark,120 分放行、
// 均分错乱;合法 JSON {} 则 config.subjects.map 崩 TypeError。
// 契约: 损坏 JSON/缺 subjects 数组 → 可读错误拒绝(不静默回退);
// 文件不存在仍回退默认(合法初始态)。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `academic-cfg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { academicService } = await import('../../src/main/services/academic-service')
const { getAppPaths } = await import('../../src/main/services/paths')

const configPath = path.join(getAppPaths().academicsDir, 'config.json')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('getConfig — 损坏/畸形守卫', () => {
  it('文件不存在回退默认(回归锚)', async () => {
    await fsp.rm(configPath, { force: true })
    const cfg = await academicService.getConfig()
    expect(Array.isArray(cfg.subjects)).toBe(true)
  })

  it('损坏 JSON 拒绝而非静默回退默认(缺陷形态: 按默认满分放行越界分)', async () => {
    await fsp.mkdir(path.dirname(configPath), { recursive: true })
    await fsp.writeFile(configPath, '{broken json', 'utf-8')
    await expect(academicService.getConfig()).rejects.toThrow(/损坏|config/i)
  })

  it('合法 JSON 但缺 subjects 数组拒绝(缺陷形态: subjects.map TypeError)', async () => {
    await fsp.writeFile(configPath, '{}', 'utf-8')
    await expect(academicService.getConfig()).rejects.toThrow(/结构|subjects/i)
  })

  it('合法配置照常(回归锚)', async () => {
    await fsp.writeFile(
      configPath,
      JSON.stringify({ subjects: [{ id: 'chinese', name: '语文', fullMark: 100 }] }),
      'utf-8',
    )
    const cfg = await academicService.getConfig()
    expect(cfg.subjects[0].fullMark).toBe(100)
  })
})
