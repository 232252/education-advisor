// batch 131 — exportLog 系统目录黑名单可被 Windows 设备路径前缀绕过
// path.normalize 不消除 \\?\ / \\.\ 前缀,'\\?\C:\...\Startup\x.log' 与
// 黑名单前缀字符串比对失配→放行写盘(Startup 无需管理员即持久化执行)。
// 用 spy 拦截 IO,守卫失效只体现在 spy 上不落盘。

import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmp = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const dir = `${tmpBase}${sep}log-export-device-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    dir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return dir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({ app: { getPath: tmp.getPath } }))

const logger = await import('../../src/main/utils/logger')

const todayStr = () => {
  const d = new Date()
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

describe('exportLog — Windows 设备路径前缀守卫', () => {
  let writeSpy: ReturnType<typeof vi.spyOn>
  const logName = `main-${todayStr()}.log`

  beforeAll(() => {
    fs.mkdirSync(tmp.dir, { recursive: true })
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    try {
      await fsp.rm(tmp.dir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })

  beforeEach(() => {
    logger.setLogLevel('debug')
    logger.initLogger('debug', tmp.dir)
    vi.spyOn(fsp, 'readFile').mockResolvedValue('stub log content' as never)
    writeSpy = vi.spyOn(fsp, 'writeFile').mockResolvedValue(undefined as never)
  })

  if (process.platform === 'win32') {
    it('\\\\?\\ 前缀 + Windows 目录拒绝(缺陷形态: 比对失配放行)', async () => {
      const bytes = await logger.exportLog(logName, '\\\\?\\C:\\Windows\\evil.log')
      expect(bytes).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('\\\\.\\ 前缀 + Windows 目录拒绝', async () => {
      const bytes = await logger.exportLog(logName, '\\\\.\\C:\\Windows\\evil.log')
      expect(bytes).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('\\\\?\\ 前缀 + Startup 目录拒绝(持久化执行防线)', async () => {
      const home = process.env.USERPROFILE || ''
      if (!home) return
      const startup = path.join(
        home,
        'AppData',
        'Roaming',
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs',
        'Startup',
        'evil.log',
      )
      const bytes = await logger.exportLog(logName, `\\\\?\\${startup}`)
      expect(bytes).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('UNC 管理共享拒绝(\\\\server\\C$\\Windows)', async () => {
      const bytes = await logger.exportLog(logName, '\\\\server\\C$\\Windows\\evil.log')
      expect(bytes).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('合法可写路径仍能导出(回归锚)', async () => {
      const target = path.join(tmp.dir, 'ok-export.log')
      const bytes = await logger.exportLog(logName, target)
      expect(bytes).toBeGreaterThan(0)
      // batch188: 导出改走原子写 —— 落盘结果不变(不再经过 fsp.writeFile)
      expect(fs.readFileSync(target, 'utf-8')).toBe('stub log content')
    })
  } else {
    it('非 Windows 平台守卫保持(回归锚)', async () => {
      const bytes = await logger.exportLog(logName, '/etc/evil.log')
      expect(bytes).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })
  }
})