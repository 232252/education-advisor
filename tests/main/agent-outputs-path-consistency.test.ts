// =============================================================
// batch 61 — write_file 产物路径与报告中心读取路径错位
// 写侧(write-text): 相对 data_archive/... → resolveAppDataDir()
//   dev = <root>/.app-data/data_archive/...
// 读侧(reports-service.getAgentOutputsDir): dev = __dirname/../..
//   = <root>/data_archive/... — 两侧差一层 .app-data,
//   agent 写的周报/谈话计划在报告中心永远看不到。
// 打包态另一缺陷: 模型给绝对路径 <安装目录>/data_archive/... 时
//   写侧原样写只读安装目录(失败或错位),须归一化到 userData。
// 契约: 写侧落点 === getAgentOutputsDir();打包态安装目录前缀归一化。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpRoot = path.join(
  fileTmpDir(),
  `outputs-path-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
const userDataDir = path.join(tmpRoot, 'userData')

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return userDataDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))

import { writeFileTool } from '../../src/main/services/files/write-text'
import { getAgentOutputsDir, listReports } from '../../src/main/services/reports-service'

beforeAll(async () => {
  await fsp.mkdir(userDataDir, { recursive: true })
})
afterAll(async () => {
  try {
    await fsp.rm(tmpRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  vi.unstubAllEnvs()
})

describe('write_file 产物路径 — 与报告中心一致', () => {
  it('开发态: 相对产物路径写侧落点 === 报告中心目录(不差 .app-data 层)', async () => {
    // 显式 dev 判定(resourcesPath 含 electron),不依赖 vitest 环境默认值
    const original = process.resourcesPath
    Object.defineProperty(process, 'resourcesPath', {
      value: path.join(tmpRoot, 'node_modules', 'electron', 'dist', 'resources'),
      configurable: true,
    })
    const name = `weekly-${Date.now()}.md`
    const created: string[] = []
    try {
      const r = await writeFileTool.execute('t', {
        path: `data_archive/agent_outputs/${name}`,
        content: '# 周报\n内容',
      })
      const text = (r.content[0] as { text?: string }).text ?? ''
      const m = text.match(/文件已写入: (.+)\n/)
      if (m?.[1]) created.push(m[1].trim())
      // 写侧回执的落点必须在报告中心目录内(缺陷: 写 .app-data 读项目根)
      const outputsDir = getAgentOutputsDir()
      expect(text).toContain(path.join(outputsDir, name))
      const listed = listReports()
      expect(listed.success).toBe(true)
      expect(listed.entries.some((e) => e.name === name)).toBe(true)
    } finally {
      Object.defineProperty(process, 'resourcesPath', {
        value: original,
        configurable: true,
      })
      // 清掉本用例写出的测试产物(无论落在哪侧目录)
      for (const p of created) {
        await fsp.rm(p, { force: true }).catch(() => undefined)
      }
    }
  })

  it('打包态: 安装目录前缀的绝对产物路径归一化到 userData', async () => {
    // 模拟打包态: resourcesPath 不含 node_modules/electron
    vi.stubEnv('RESOURCES_PATH', '')
    const original = process.resourcesPath
    Object.defineProperty(process, 'resourcesPath', {
      value: path.join(tmpRoot, 'install', 'resources'),
      configurable: true,
    })
    try {
      const installOutputs = path.join(
        tmpRoot,
        'install',
        'data_archive',
        'agent_outputs',
        'plan.json',
      )
      const r = await writeFileTool.execute('t', {
        path: installOutputs,
        content: '{"plan":[]}',
      })
      const text = (r.content[0] as { text?: string }).text ?? ''
      // 不得写进安装目录;落点必须在 userData 下
      expect(text).not.toContain(path.join(tmpRoot, 'install'))
      expect(text).toContain(userDataDir)
      const written = path.join(userDataDir, 'data_archive', 'agent_outputs', 'plan.json')
      expect(await fsp.readFile(written, 'utf-8')).toBe('{"plan":[]}')
    } finally {
      Object.defineProperty(process, 'resourcesPath', {
        value: original,
        configurable: true,
      })
    }
  })
})