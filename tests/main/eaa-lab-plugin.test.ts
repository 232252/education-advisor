import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'
import { buildAgentConfig } from '../../src/main/services/agent/config'
import {
  EAA_LAB_TOOLS,
  EAA_PLUGINS,
  pluginForToolName,
} from '../../src/main/services/dsh/eaa-tools-contract'

const ROOT = process.cwd()
const LAB_DIR = join(ROOT, 'vendor', 'eaa-lab')

describe('eaa-lab 官方 bundle', () => {
  it('EAA_PLUGINS 将九个工具映射到 lab/serverName 与专属环境变量', () => {
    const plugin = EAA_PLUGINS.find((entry) => entry.dirName === 'eaa-lab')
    expect(plugin).toEqual({
      dirName: 'eaa-lab',
      serverName: 'lab',
      urlEnv: 'EAA_LAB_MCP_URL',
      tokenEnv: 'EAA_LAB_MCP_TOKEN',
      toolNames: EAA_LAB_TOOLS,
    })
    expect(EAA_LAB_TOOLS).toEqual([
      'lab_list_rooms',
      'lab_get_unit',
      'lab_search_items',
      'lab_import_source',
      'lab_fill_gaps',
      'lab_check_experiment',
      'lab_upsert_item',
      // 实验申请走应用自己的数据,与台账同一个插件连接 (ADR 0016)
      'lab_list_applications',
      'lab_decide_application',
    ])
    for (const name of EAA_LAB_TOOLS) expect(pluginForToolName(name)).toBe(plugin)
    expect(pluginForToolName('eaa_score').serverName).toBe('eaa')
  })

  it('package.json / host.js / cordis patch 与 eaa-roster 同形', () => {
    const pkg = JSON.parse(readFileSync(join(LAB_DIR, 'package.json'), 'utf8'))
    expect(pkg).toMatchObject({
      name: '@education-advisor/eaa-lab',
      version: '0.1.0',
      private: true,
      type: 'module',
      main: './host.js',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    })
    expect(readFileSync(join(LAB_DIR, 'host.js'), 'utf8')).toBe(
      readFileSync(join(ROOT, 'vendor', 'eaa-roster', 'host.js'), 'utf8'),
    )

    const labPatch = readFileSync(join(LAB_DIR, 'cordis.patch.yml'), 'utf8')
    const rosterPatch = readFileSync(join(ROOT, 'vendor', 'eaa-roster', 'cordis.patch.yml'), 'utf8')
    for (const line of [
      "name: '@deepseek-ai/dsh-mcp-client'",
      'transport: streamable-http',
      'serverName: lab',
      'disabled: !!js "!process.env.EAA_LAB_MCP_URL"',
      "process.env.EAA_LAB_MCP_URL || 'http://127.0.0.1:9/mcp/unused'",
      "process.env.EAA_LAB_MCP_TOKEN ? 'Bearer ' + process.env.EAA_LAB_MCP_TOKEN : 'Bearer unused'",
      'toolCallTimeoutMs: 120000',
      'failOnStartupError: true',
    ]) {
      expect(labPatch).toContain(line)
    }
    expect(rosterPatch).toContain('toolCallTimeoutMs: 120000')
    expect(labPatch.match(/^- insert:/m)).not.toBeNull()
    expect(labPatch.match(/^    - id: eaa-lab$/m)).not.toBeNull()
  })

  it('electron-builder 将 eaa-lab 放进 extraResources', () => {
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(builder).toContain('from: vendor/eaa-lab/')
    expect(builder).toContain('to: eaa-lab/')
  })

  it('主协调显式获得 lab_read/lab_write，旧 override 不会冻结掉新默认能力', () => {
    const doc = parse(readFileSync(join(ROOT, 'config', 'agents.yaml'), 'utf8')) as {
      agents: Array<{ id: string; capabilities?: string[] }>
    }
    const main = doc.agents.find((agent) => agent.id === 'main')
    expect(main?.capabilities).toEqual(expect.arrayContaining(['lab_read', 'lab_write']))

    const oldOverride = { capabilities: ['read', 'add_event'] }
    const built = buildAgentConfig(
      { id: 'main', capabilities: main?.capabilities },
      oldOverride,
    )
    expect(built?.capabilities).toEqual(expect.arrayContaining(['lab_read', 'lab_write']))
  })
})
