// =============================================================
// File Tools — CSV 写入工具(write_csv,含 CSV 转义与 UTF-8-BOM 处理)
// 从 file-tools.ts 拆分(纯重构,逻辑逐字搬移)
// =============================================================

import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { AgentTool } from '@main/services/llm-contracts'
import { Type } from 'typebox'
import { atomicWrite } from '../../utils/atomic-write'
import { assertWritableTarget, validateFilePath } from './security'
import { textResult } from './shared'

// =============================================================
// Schema 定义
// =============================================================

const writeCsvParams = Type.Object({
  path: Type.String({ description: 'CSV 文件绝对路径（.csv）' }),
  headers: Type.Array(Type.String(), { description: '表头列名数组' }),
  rows: Type.Array(Type.Array(Type.String()), {
    description: '数据行数组，每行是字符串数组',
  }),
  encoding: Type.Optional(
    Type.String({
      description: '编码，默认 utf-8-sig（兼容 Excel 打开中文）；仅支持 utf-8 / utf-8-sig',
    }),
  ),
})

// =============================================================
// 6. 写入 CSV 文件
// =============================================================
export const writeCsvTool: AgentTool<typeof writeCsvParams> = {
  name: 'write_csv',
  label: '写入 CSV',
  description:
    '创建 CSV 文件并写入表头和数据行。默认使用 UTF-8-BOM 编码（Excel 可直接打开中文不乱码）。你运行在本地桌面，拥有文件系统写入权限。',
  parameters: writeCsvParams,
  execute: async (_toolCallId, params, signal) => {
    // F1 修复: pi-agent-core 以 execute(id, args, signal) 传入 AbortSignal,入口协作式中止
    if (signal?.aborted) return textResult('已取消')
    validateFilePath(params.path)
    const resolvedPath = path.resolve(params.path)
    // batch195: 与 write_file 同口径,拒绝写应用数据/安装目录
    assertWritableTarget(resolvedPath)
    const dir = path.dirname(resolvedPath)
    try {
      await fsp.mkdir(dir, { recursive: true })
    } catch (err) {
      throw new Error(`创建目录失败: ${dir} - ${(err as Error).message}`)
    }

    // CSV 转义：包含逗号、引号、换行的字段用双引号包裹
    const escapeField = (field: string): string => {
      // batch55: CSV 注入中和 — 文本以 = + - @ 开头前置单引号,
      // 否则 Excel 打开把单元格当公式执行(=HYPERLINK 钓鱼)。
      // 与 summary-export csvCell 同口径;本工具字段均为文本。
      let s = field
      // batch82: 跳过前导 \t\r 再判公式前缀(OWASP 0x09/0x0D 绕过,与 csvCell 同口径)
      // batch136: 字符类补空格 — ' =1+1'(0x20 前导)原不中和直达 Excel。
      if (/^[\t\r ]*[=+\-@]/.test(s)) s = `'${s}`
      if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return `"${s.replace(/"/g, '""')}"`
      }
      return s
    }

    const lines: string[] = []
    lines.push(params.headers.map(escapeField).join(','))
    for (const row of params.rows) {
      lines.push(row.map(escapeField).join(','))
    }

    // UTF-8-BOM 前缀（Excel 兼容性）
    const encoding = params.encoding || 'utf-8-sig'
    // batch65: 不支持的编码明确报错 — 原 schema 宣称可选 gbk 但恒写
    // utf-8 且回执显示 gbk 假成功,教师供旧系统导入得到乱码。
    const enc = encoding.toLowerCase().replace(/[\s_-]/g, '')
    // bom/sig 单独出现是既有契约支持的别名(均写 utf-8+BOM)
    const supported = ['utf8', 'utf8sig', 'utf8bom', 'bom', 'sig'].includes(enc)
    if (!supported) {
      throw new Error(
        `不支持的编码 "${params.encoding}"。本工具仅支持 utf-8 / utf-8-sig(带 BOM,Excel 兼容);GBK 等旧编码请先用 utf-8-sig 导出后自行转换。`,
      )
    }
    const bom = enc.includes('sig') || enc.includes('bom') ? '\uFEFF' : ''
    const content = bom + lines.join('\r\n')

    try {
      // batch186: 原子写 —— write_csv 会覆盖教师原文件,直接 writeFile 是先截断
      // 再写,失败时原文件被毁只剩半份 CSV(少了行却看不出来)。
      await atomicWrite(resolvedPath, content)
    } catch (err) {
      throw new Error(`写入 CSV 文件失败: ${resolvedPath} - ${(err as Error).message}`)
    }

    let stat: fs.Stats
    try {
      stat = await fsp.stat(resolvedPath)
    } catch (err) {
      throw new Error(`获取写入文件信息失败: ${resolvedPath} - ${(err as Error).message}`)
    }
    return textResult(
      `✅ CSV 已写入: ${resolvedPath}\n` +
        `列: ${params.headers.join(', ')}\n` +
        `数据行: ${params.rows.length}\n` +
        `编码: ${encoding}\n` +
        `大小: ${stat.size} bytes`,
    )
  },
}
