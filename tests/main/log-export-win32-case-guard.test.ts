// =============================================================
// batch 90 — 日志导出的系统目录守卫在 Windows 上须大小写不敏感
// 缺陷: exportLog 用 normalizedTarget.startsWith(blocked + path.sep) 比对
// 硬编码前缀('C:\Windows' / 'C:\Program Files' / 用户 Startup),而 Windows
// 路径大小写不敏感、path.normalize 也不改大小写 → 'c:\windows\evil.log'
// 与 'C:\WINDOWS\evil.log' 均绕过守卫被实际写盘。
// H-3 想拦的「渲染进程被攻破后覆盖系统/启动项文件」在这条大小写变体上
// 重新打开:写 Startup 目录即等于持久化执行。
// 本测试用 spy 拦截 writeFile/readFile —— 守卫失效时断言失败,
// 绝不会真的写入系统目录。
// =============================================================

import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmp = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const dir = `${tmpBase}${sep}log-export-case-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

describe('batch90: exportLog Windows 系统目录守卫大小写不敏感', () => {
  let writeSpy: ReturnType<typeof vi.spyOn>
  let readSpy: ReturnType<typeof vi.spyOn>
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

  beforeEach(async () => {
    logger.setLogLevel('debug')
    logger.initLogger('debug', tmp.dir)
    // 拦截 IO: readFile 直接给出内容(让流程走到 writeFile),
    // writeFile 仅记录调用 —— 守卫若失效只会体现在 spy 上,不落盘。
    readSpy = vi.spyOn(fsp, 'readFile').mockResolvedValue('stub log content' as never)
    writeSpy = vi.spyOn(fsp, 'writeFile').mockResolvedValue(undefined as never)
  })

  if (process.platform === 'win32') {
    const variants: Array<[string, string]> = [
      ['全小写盘符与目录', 'c:\\windows\\evil.log'],
      ['全大写目录', 'C:\\WINDOWS\\evil.log'],
      ['混合大小写', 'C:\\WiNdOwS\\evil.log'],
      ['Program Files 全小写', 'c:\\program files\\evil.log'],
      ['Program Files 大写', 'C:\\PROGRAM FILES\\evil.log'],
      ['Program Files (x86) 小写', 'c:\\program files (x86)\\evil.log'],
      ['ProgramData 小写', 'c:\\programdata\\evil.log'],
      ['System32 深层子目录小写', 'c:\\windows\\system32\\drivers\\evil.log'],
      ['正斜杠混写', 'c:/windows/evil.log'],
    ]

    for (const [label, target] of variants) {
      it(`拒绝写入系统目录(${label}: ${target})`, async () => {
        const bytes = await logger.exportLog(logName, target)
        expect(bytes).toBe(0)
        expect(writeSpy).not.toHaveBeenCalled()
      })
    }

    it('拒绝写入用户 Startup 目录(大小写变体)', async () => {
      const home = process.env.USERPROFILE || ''
      if (!home) return // 无 home 时无该前缀,跳过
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
      const bytes = await logger.exportLog(logName, startup.toUpperCase())
      expect(bytes).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('合法可写路径仍能导出(不因大小写归一误伤)', async () => {
      const target = path.join(tmp.dir, 'ok-export.log')
      const bytes = await logger.exportLog(logName, target)
      expect(bytes).toBeGreaterThan(0)
      // batch188: 导出改走原子写 —— 断言落盘结果(不再经过 fsp.writeFile)
      expect(fs.readFileSync(target, 'utf-8')).toBe('stub log content')
    })
  } else {
    it('非 Windows 平台: 系统目录守卫保持大小写敏感(POSIX 语义)', async () => {
      const bytes = await logger.exportLog(logName, '/etc/evil.log')
      expect(bytes).toBe(0)
      expect(writeSpy).not.toHaveBeenCalled()
    })

    it('非 Windows 平台: 合法路径仍能导出', async () => {
      const target = path.join(tmp.dir, 'ok-export.log')
      const bytes = await logger.exportLog(logName, target)
      expect(bytes).toBeGreaterThan(0)
      // batch188: 导出改走原子写 —— 断言落盘结果(不再经过 fsp.writeFile)
      expect(fs.readFileSync(target, 'utf-8')).toBe('stub log content')
    })
  }

  it('readFile 失败时不写出(既有 fail-closed 行为回归锚)', async () => {
    readSpy.mockRejectedValue(new Error('ENOENT') as never)
    const target = path.join(tmp.dir, 'should-not-exist.log')
    const bytes = await logger.exportLog(logName, target)
    expect(bytes).toBe(0)
    expect(writeSpy).not.toHaveBeenCalled()
  })
})
