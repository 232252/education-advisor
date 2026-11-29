// =============================================================
// 读 Excel 文件为工作簿(花名册 / 成绩导入与 agent 的 Excel 文件工具共用)
//
// 自己读字节再交给 XLSX.read,不用 XLSX.readFile(batch230):
//   SheetJS 0.20 起,npm 包就是 CDN 的独立构建 —— ESM 入口(xlsx.mjs)不带 Node 的 fs,
//   readFile 直接报「Cannot access file」;CJS 入口(xlsx.js)自带 fs。主进程产物走 require(CJS),
//   测试经 vite-node 走 ESM:同一个调用两头结果不同。自己读字节,两头一致。
//   写盘同理:只用 XLSX.write 拿 Buffer 再走 atomicWrite(batch185 / 186)。
// =============================================================

import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'

/**
 * 读一个 Excel 文件(.xlsx / .xls)为工作簿。CSV 的文本解码在调用方
 * (SheetJS 对字节输入默认按 cp1252 读 csv,中文会乱码)。
 * 同步阻塞(xlsx 库没有异步版本),不要在高频路径调用;错误由调用方包装。
 */
export function readExcelWorkbook(filePath: string): XLSX.WorkBook {
  return XLSX.read(readFileSync(filePath), { type: 'buffer' })
}
