// =============================================================
// batch 195 — 文件写入工具必须拒绝写「应用自己管理的数据」
//
// 缺陷:write_file / write_csv / write_excel 的路径来自模型/教师自然语言,
// 而现有的 validateFilePath 只挡 `..` 段。模型幻觉(或教师说"帮我改一下配置")
// 时可以直接写 `<userData>/settings.json`、`agents.user.yaml`、`mcp.user.yaml`、
// `cron.user.json`、备份目录等 —— 应用数据被非结构化文本覆盖后,设置/定时任务/
// 渠道凭证损坏,教师与日志都很难定位原因(而且 write_file 现在是原子写,损坏
// 会是"完整但错误"的内容,更难察觉)。
//
// 契约:
//   1) 应用数据根(userData / .app-data)内、安装目录内的路径 → 明确拒绝,
//      文案说明"受保护"与替代做法;
//   2) agent 产物目录(agent_outputs)之下仍可写(相对产出路径归一化后落这里);
//   3) 教师指定的普通目录(桌面/文档/临时目录)照常可写。
// =============================================================

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}write-guard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    root,
    userData: `${root}${sep}userData`,
    outputs: `${root}${sep}userData${sep}data_archive${sep}agent_outputs`,
    teacherDir: `${root}${sep}documents`,
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mocks.userData
      throw new Error(`Unexpected path: ${name}`)
    },
    isPackaged: false,
  },
}))
vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

const { writeFileTool } = await import('../../../src/main/services/file-tools')
import { writeCsvTool, writeExcelTool } from '../../../src/main/services/file-tools'
import { resolveAgentOutputsDir } from '../../../src/main/services/paths'

beforeAll(() => {
  mkdirSync(mocks.userData, { recursive: true })
  mkdirSync(mocks.teacherDir, { recursive: true })
})
afterAll(() => {
  rmSync(mocks.root, { recursive: true, force: true })
})

describe('文件写入工具 — 保护应用自有数据', () => {
  it('write_file 写 userData 下的应用文件(settings.json)→ 拒绝', async () => {
    await expect(
      writeFileTool.execute('t1', {
        path: path.join(mocks.userData, 'settings.json'),
        content: '{"general":{}}',
      }),
    ).rejects.toThrow(/受保护/)
  })

  it('write_csv 写 cron.user.json → 拒绝;write_excel 写备份目录 → 拒绝', async () => {
    await expect(
      writeCsvTool.execute('t2', {
        path: path.join(mocks.userData, 'cron.user.json'),
        headers: ['a'],
        rows: [['1']],
      }),
    ).rejects.toThrow(/受保护/)

    await expect(
      writeExcelTool.execute('t3', {
        path: path.join(mocks.userData, 'backups', 'x.xlsx'),
        sheets: [{ name: 's', headers: ['a'], rows: [['1']] }],
      }),
    ).rejects.toThrow(/受保护/)
  })

  it('教师普通目录照常可写(回归锚)', async () => {
    const target = path.join(mocks.teacherDir, 'report.md')
    const r = await writeFileTool.execute('t4', { path: target, content: '# ok' })
    expect(String((r.content[0] as { text: string }).text)).toContain('文件已写入')
  })

  it('agent 产物目录仍可写(相对产出路径归一化后落在这里)', async () => {
    const target = path.join(resolveAgentOutputsDir(), 'weekly.md')
    const r = await writeFileTool.execute('t5', { path: target, content: '# weekly' })
    expect(String((r.content[0] as { text: string }).text)).toContain('文件已写入')
  })
})
