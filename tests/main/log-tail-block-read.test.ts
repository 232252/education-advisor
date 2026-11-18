// =============================================================
// batch 111 — readLogTail 全量读文件,大日志拖垮主进程
// tail 语义却 fsp.readFile 整文件再 split;日志无单文件大小轮转
// (仅 30 天保留),单日可达数百 MB。契约: 只读文件尾部所需块,
// 不整文件读入;结果与全量读一致。
// =============================================================

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  // hoisted 内不能用外部 import 的 path/os(提升时序未初始化),用 process.env 拼路径
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}log-tail-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return { userDataDir: tmpDir }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mocks.userDataDir
      throw new Error(`Unexpected path: ${name}`)
    },
    isPackaged: false,
    getVersion: () => '0.0.0',
  },
}))

import { readLogTail, searchLog } from '../../src/main/utils/log/query'

const logsDir = path.join(mocks.userDataDir, 'logs')
const logName = 'main-2026-11-18.log'

beforeAll(async () => {
  await fsp.mkdir(logsDir, { recursive: true })
  // 20000 行,每行 ~60 字节 ≈ 1.2MB;tail 100 行只需尾部几 KB
  const lines = Array.from(
    { length: 20000 },
    (_, i) => `2026-11-18T00:00:00.000Z [INFO] line-${i} ${'x'.repeat(40)}`,
  )
  await fsp.writeFile(path.join(logsDir, logName), `${lines.join('\n')}\n`, 'utf-8')
})

afterAll(async () => {
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true }).catch(() => {})
})

describe('readLogTail — 尾部块读', () => {
  it('不整文件读入(缺陷形态: readFile 全量)', async () => {
    const spy = vi.spyOn(fsp, 'readFile')
    await readLogTail(logName, 100)
    // 契约: 不得对目标日志文件调用整文件 readFile
    const wholeReads = spy.mock.calls.filter((c) => String(c[0]).endsWith(logName))
    expect(wholeReads.length).toBe(0)
    spy.mockRestore()
  })

  it('tail 100 行结果正确(与全量读口径一致: 末尾换行 split 空元素占 1 位)', async () => {
    const tail = await readLogTail(logName, 100)
    // 全量读口径: content.split('\n').slice(-100) — 文件末尾 '\n' 产生
    // 尾部空元素占最后 1 位,实际内容行 99 条(line-19901..line-19999)。
    const parts = tail.split('\n')
    expect(parts.length).toBe(100)
    expect(parts[99]).toBe('')
    expect(parts[98]).toContain('line-19999')
    expect(parts[0]).toContain('line-19901')
  })

  it('lines 大于文件行数: 返回全部行', async () => {
    const tail = await readLogTail(logName, 30000)
    const lines = tail.split('\n').filter((l) => l.length > 0)
    expect(lines.length).toBe(20000)
    expect(lines[0]).toContain('line-0')
  })

  it('lines<=0 返回空串(回归锚)', async () => {
    expect(await readLogTail(logName, 0)).toBe('')
    expect(await readLogTail(logName, -5)).toBe('')
  })

  it('searchLog 大窗口也只读尾部块', async () => {
    const spy = vi.spyOn(fsp, 'readFile')
    const out = await searchLog(logName, 'line-19999', 200)
    expect(out).toContain('line-19999')
    const wholeReads = spy.mock.calls.filter((c) => String(c[0]).endsWith(logName))
    expect(wholeReads.length).toBe(0)
    spy.mockRestore()
  })

  it('路径穿越仍拒绝(回归锚)', async () => {
    expect(await readLogTail('../outside.log', 10)).toBe('')
  })

  it('不存在的文件返回空串(回归锚)', async () => {
    expect(await readLogTail('main-1999-01-01.log', 10)).toBe('')
  })
})
