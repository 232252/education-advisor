// =============================================================
// batch 99 — resolveSessionFile 异盘绝对路径绕过(隐私)
// Windows 下 relPath 为异盘绝对路径(D:\x)时 path.relative 返回
// 绝对路径、不以 '..' 开头,resolve(dir,rel)===full 恒成立 → 放行,
// 经 workspace save-as 可另存任意盘文件。
// 契约: 解析结果必须仍在会话目录内;目录外(含异盘/UNC)一律 null。
// 用 path.win32 语义构造,跨平台可测。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

// 以 win32 路径语义运行(生产缺陷仅在 Windows 形态出现)
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof import('node:path')>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

// stat 恒返回普通文件 — 排除"文件不存在"兜底,精确打中路径守卫
vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(async () => undefined),
  readdir: vi.fn(async () => []),
  stat: vi.fn(async () => ({ isFile: () => true, size: 1 })),
}))

const { resolveSessionFile, sessionWorkspaceDir } = await import(
  '../../src/main/services/dsh/session-workspace'
)

const ROOT = 'C:\\app\\data'

describe('resolveSessionFile — 异盘/UNC 绝对路径', () => {
  it('异盘绝对路径拒绝(缺陷形态: relative 不以 .. 开头被放行)', async () => {
    expect(await resolveSessionFile(ROOT, 's1', 'D:\\secret.txt')).toBeNull()
  })

  it('UNC 路径拒绝', async () => {
    expect(await resolveSessionFile(ROOT, 's1', '\\\\server\\share\\x.txt')).toBeNull()
  })

  it('同盘目录外绝对路径拒绝', async () => {
    expect(await resolveSessionFile(ROOT, 's1', 'C:\\Windows\\win.ini')).toBeNull()
  })

  it('会话目录内相对路径照常(回归锚)', async () => {
    const dir = sessionWorkspaceDir(ROOT, 's1') as string
    expect(await resolveSessionFile(ROOT, 's1', 'out\\report.md')).toBe(
      `${dir}\\out\\report.md`,
    )
  })

  it('相对穿越仍拒绝(回归锚)', async () => {
    expect(await resolveSessionFile(ROOT, 's1', '..\\s2\\secret.txt')).toBeNull()
  })
})
