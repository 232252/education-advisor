// =============================================================
// File Tools — 文本写入工具(write_file)
// 从 file-tools.ts 拆分(纯重构,逻辑逐字搬移)
// =============================================================

import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { AgentTool } from '@main/services/llm-contracts'
import { Type } from 'typebox'
import { atomicWrite } from '../../utils/atomic-write'
import { isDevRuntime, resolveAgentOutputsDir } from '../paths'
import { assertWritableTarget, validateFilePath } from './security'
import { textResult } from './shared'

// =============================================================
// Schema 定义
// =============================================================

const writeFileParams = Type.Object({
  path: Type.String({ description: '要写入的文件绝对路径（如 C:\\Users\\...\\output.txt）' }),
  content: Type.String({ description: '要写入的文本内容' }),
})

/**
 * batch61: 写路径解析(导出供测试直验)。
 * ①相对 data_archive/... 或 agent_outputs/... → 统一产物目录;
 * ②打包态绝对路径含安装目录前缀的产物路径 → 归一化到 userData;
 * ③其余路径保持原语义(path.resolve)。
 */
export function resolveWritePath(raw: string): string {
  const OUTPUTS_RE = /^(?:data_archive[\\/]agent_outputs|agent_outputs)[\\/](.*)$/
  if (!path.isAbsolute(raw)) {
    const m = raw.match(OUTPUTS_RE)
    if (m) return path.join(resolveAgentOutputsDir(), m[1])
    // 相对 data_archive/ 其他子路径: 与产物同根(data_archive 的父目录)
    const da = raw.match(/^data_archive[\\/](.*)$/)
    if (da) {
      const base = path.dirname(path.dirname(resolveAgentOutputsDir()))
      return path.join(base, 'data_archive', da[1])
    }
    return path.resolve(raw)
  }
  if (!isDevRuntime()) {
    // 打包态: 安装目录(resources 的上一级)前缀的产物路径归一化
    const installRoot = path.dirname(process.resourcesPath || '')
    const norm = path.resolve(raw)
    const rel = path.relative(installRoot, norm)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const m = rel.match(OUTPUTS_RE)
      if (m) return path.join(resolveAgentOutputsDir(), m[1])
    }
  }
  return path.resolve(raw)
}

// =============================================================
// 4. 写入文本文件
// =============================================================
export const writeFileTool: AgentTool<typeof writeFileParams> = {
  name: 'write_file',
  label: '写入文件',
  description:
    '将文本内容写入本地文件（支持 .txt, .md, .csv, .json, .yaml 等文本格式）。文件不存在时自动创建，已存在时覆盖。用本工具写教师给出的路径。',
  parameters: writeFileParams,
  execute: async (_toolCallId, params, signal) => {
    // F1 修复: pi-agent-core 以 execute(id, args, signal) 传入 AbortSignal,入口协作式中止
    if (signal?.aborted) return textResult('已取消')
    validateFilePath(params.path)
    // batch61: 产物路径统一接 resolveAgentOutputsDir(与报告中心同源)。
    // 原写侧 resolveAppDataDir(dev=.app-data) 与读侧 __dirname 上两级错位,
    // agent 写的周报在报告中心不可见。打包态另归一化安装目录前缀的绝对
    // 路径(模型按 cwd 拼出的 <安装目录>/data_archive/... 写只读目录必失败)。
    const resolvedPath = resolveWritePath(params.path)
    // batch195: 拒绝写应用自己的数据/安装目录(模型幻觉或「帮我改下配置」会覆盖 settings 等)
    assertWritableTarget(resolvedPath)

    // 确保父目录存在
    const dir = path.dirname(resolvedPath)
    try {
      await fsp.mkdir(dir, { recursive: true })
    } catch (err) {
      throw new Error(`创建目录失败: ${dir} - ${(err as Error).message}`)
    }

    try {
      // batch186: 原子写 —— write_file 会覆盖教师原文件,直接 writeFile 是先截断
      // 再写:磁盘满/被占用/中途崩溃时原文件被毁、只剩半份(且回执是"失败",
      // 教师以为没动过)。原子写失败时原文件保持原样。
      await atomicWrite(resolvedPath, params.content)
    } catch (err) {
      throw new Error(`写入文件失败: ${resolvedPath} - ${(err as Error).message}`)
    }

    let stat: fs.Stats
    try {
      stat = await fsp.stat(resolvedPath)
    } catch (err) {
      throw new Error(`获取写入文件信息失败: ${resolvedPath} - ${(err as Error).message}`)
    }
    return textResult(`✅ 文件已写入: ${resolvedPath}\n大小: ${stat.size} bytes`)
  },
}
