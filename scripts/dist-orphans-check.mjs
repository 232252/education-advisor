#!/usr/bin/env node
// =============================================================
// scripts/dist-orphans-check.mjs — dist/main 残留产物守卫(build 后运行)
//
// vite.config.main.ts 与 preload 共用 dist/main,带哈希的 chunk 每构建一次新增一份;
// 入口引用不到的旧 chunk 是「孤儿」,打包会把它们原样带上(2026-11-28 本地积到
// 205 个文件 / 41.65 MiB,Setup.exe 超预算)。主进程构建每次写出后会自动回收,
// 本脚本在构建之后复核一次;打包包装脚本(run-electron-builder.mjs)用同一套判定。
// 退出码: 0 通过 / 1 有孤儿或无法判定 / 2 dist/main 缺失(提示先 build)
// =============================================================

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findOrphanFiles, formatOrphanReport } from './lib/dist-orphans.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const report = formatOrphanReport(findOrphanFiles(join(ROOT, 'dist', 'main')))
const print = report.code === 0 ? console.log : console.error
for (const line of report.lines) print(line)
process.exit(report.code)
