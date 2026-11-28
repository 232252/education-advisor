// =============================================================
// batch 147 — MCP spawn env 的脏值归一与 PATH 变体合并(spawn-env 原覆盖率 0%)
//
// 缺陷 1: server.env 来自用户可编辑的 MCP 配置(UI 表单 / JSON 导入),
//   运行时可能是数字/布尔/对象/数组。原实现整段展开进 spawn env ——
//   对象会变成 `[object Object]` 传给 MCP server,子进程拿到垃圾值后
//   报错信息与教师填的配置完全对不上;含 '=' 或 NUL 的键名不可用。
// 缺陷 2: Windows 的 process.env 可能同时存在 'Path' 与 'PATH'(JS 对象大小写
//   敏感)。原实现只往"第一个找到的键"追加新路径,另一个变体保持旧值 ——
//   子进程归一化后拿到哪一份取决于顺序,可能恰好是没有新路径的那份,
//   表现为"明明加了 PATH 却还 ENOENT",且**清空 server.env 也无法复现**。
// =============================================================

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildSpawnEnv,
  resolveSpawnCommand,
  sanitizeServerEnv,
} from '../../src/main/services/mcp/spawn-env'

const originalPlatform = process.platform
const savedEnv: Record<string, string | undefined> = {}

function stubPlatform(platform: string): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function saveEnv(keys: string[]): void {
  for (const k of keys) savedEnv[k] = process.env[k]
}

function restoreEnv(keys: string[]): void {
  for (const k of keys) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  vi.restoreAllMocks()
})

describe('sanitizeServerEnv — 只留标量并转字符串', () => {
  it('字符串/数字/布尔保留,数字布尔转字符串', () => {
    const { env, dropped } = sanitizeServerEnv({
      TOKEN: 'abc',
      PORT: 8080,
      FLAG: true,
      RATIO: 0.5,
    })
    expect(env).toEqual({ TOKEN: 'abc', PORT: '8080', FLAG: 'true', RATIO: '0.5' })
    expect(dropped).toEqual([])
  })

  it('对象/数组/null/undefined/NaN 一律丢弃,绝不变成 [object Object]', () => {
    const { env, dropped } = sanitizeServerEnv({
      OBJ: { a: 1 },
      ARR: [1, 2],
      NUL: null,
      UNDEF: undefined,
      NAN: Number.NaN,
      INF: Number.POSITIVE_INFINITY,
      OK: 'v',
    })
    expect(env).toEqual({ OK: 'v' })
    expect(env.OBJ).toBeUndefined()
    expect(dropped.sort()).toEqual(['ARR', 'INF', 'NAN', 'NUL', 'OBJ', 'UNDEF'])
  })

  it('非法键名(空/含 =/含 NUL)丢弃', () => {
    const { env, dropped } = sanitizeServerEnv({
      '': 'x',
      'A=B': 'x',
      'C\0D': 'x',
      GOOD: 'y',
    })
    expect(env).toEqual({ GOOD: 'y' })
    expect(dropped).toHaveLength(3)
  })

  it('非对象输入安全返回空(防脏配置)', () => {
    expect(sanitizeServerEnv(undefined).env).toEqual({})
    expect(sanitizeServerEnv(null as never).env).toEqual({})
    expect(sanitizeServerEnv('str' as never).env).toEqual({})
  })
})

describe('buildSpawnEnv — 叠加与 PATH 处理', () => {
  it('server.env 覆盖 process.env 同名键,且脏值不进 env', () => {
    saveEnv(['EAA_TEST_SHARED', 'EAA_TEST_DIRTY'])
    process.env.EAA_TEST_SHARED = 'from-process'
    const env = buildSpawnEnv({ EAA_TEST_SHARED: 'from-server', EAA_TEST_DIRTY: { x: 1 } as never })
    expect(env.EAA_TEST_SHARED).toBe('from-server')
    expect(env.EAA_TEST_DIRTY).toBeUndefined()
    restoreEnv(['EAA_TEST_SHARED', 'EAA_TEST_DIRTY'])
  })

  it('Windows 上 process.env 与 server.env 的 PATH 大小写变体合并成单键且不丢内容', () => {
    stubPlatform('win32')
    saveEnv(['Path', 'PATH'])
    // Node 在 Windows 上把 process.env 归一成大小写不敏感对象,双变体只能来自
    // 「process.env 的某个变体 + server.env 里另写的变体」—— 这正是配置文件
    // 手写 PATH 时的真实形态。先读出当前进程里实际的键名,再取相反的大小写。
    const actualKey =
      Object.keys({ ...process.env }).find((k) => k.toLowerCase() === 'path') ?? 'Path'
    process.env[actualKey] = 'C:\\from-process-path'
    const flippedKey = actualKey === 'Path' ? 'PATH' : 'Path'
    const env = buildSpawnEnv({ [flippedKey]: 'C:\\from-server-path' })
    const pathKeys = Object.keys(env).filter((k) => k.toLowerCase() === 'path')
    expect(pathKeys).toHaveLength(1)
    const merged = env[pathKeys[0] as string] ?? ''
    expect(merged).toContain('C:\\from-process-path')
    expect(merged).toContain('C:\\from-server-path')
    restoreEnv(['Path', 'PATH'])
  })

  it('已存在的新路径不重复追加(去重,Windows 大小写不敏感)', () => {
    stubPlatform('win32')
    saveEnv(['Path', 'PATH'])
    // 让一个"常见 Node 路径"恰好已在 PATH 中:@APPDATA%\npm
    const appData = process.env.APPDATA
    if (appData) {
      const npmDir = join(appData, 'npm')
      process.env.Path = `${npmDir.toUpperCase()}`
      delete process.env.PATH
      const env = buildSpawnEnv()
      const value = Object.entries(env).find(([k]) => k.toLowerCase() === 'path')?.[1] ?? ''
      const occurrences = value
        .split(';')
        .filter((seg) => seg.trim().toLowerCase() === npmDir.toLowerCase()).length
      expect(occurrences).toBeLessThanOrEqual(1)
    }
    restoreEnv(['Path', 'PATH'])
  })
})

describe('resolveSpawnCommand — Windows npx/npm 解析', () => {
  it('非 Windows: 原样返回', () => {
    stubPlatform('darwin')
    expect(resolveSpawnCommand('npx', { PATH: '/usr/bin' })).toBe('npx')
  })

  it('Windows + PATH 中有 npx.cmd: 返回绝对路径', () => {
    stubPlatform('win32')
    const dir = mkdtempSync(join(tmpdir(), 'mcp-spawn-'))
    writeFileSync(join(dir, 'npx.cmd'), '@echo off')
    const resolved = resolveSpawnCommand('npx', { Path: dir })
    expect(resolved).toBe(join(dir, 'npx.cmd'))
  })

  it('Windows + 找不到: 原样返回(保留原 spawn 行为)', () => {
    stubPlatform('win32')
    const dir = mkdtempSync(join(tmpdir(), 'mcp-spawn-empty-'))
    expect(resolveSpawnCommand('npm', { Path: dir })).toBe('npm')
  })

  it('Windows + 非 npx/npm 命令: 不解析', () => {
    stubPlatform('win32')
    expect(resolveSpawnCommand('node', { Path: 'C:\\x' })).toBe('node')
  })
})
