// =============================================================
// atomic-write 残留清扫测试 — 后缀形态精确匹配 / 不误删 / 目录缺失静默
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { atomicWrite, sweepAtomicTmpResidue } from '../../../src/main/utils/atomic-write'
import { tempDirAsync } from '../helpers/temp-dir'

// 在任何 spy 安装前捕获原始函数值: vi.spyOn(fsp,…) 改写的是属性,
// 已捕获的函数引用不受影响,桩内调用它不会自递归。
const realMkdir = fsp.mkdir

async function makeDir(): Promise<string> {
  return tempDirAsync('ea-atomic-')
}

describe('sweepAtomicTmpResidue', () => {
  it('删除崩溃残留形态的 tmp 文件,保留正常文件', async () => {
    const dir = await makeDir()
    await fsp.writeFile(path.join(dir, 'agents.user.yaml.tmp.1234.1788562215471.bpxom5'), 'x')
    await fsp.writeFile(path.join(dir, 'mcp.user.yaml.tmp.99.1000000.abc123'), 'x')
    await fsp.writeFile(path.join(dir, 'agents.user.yaml'), 'keep-me')
    await fsp.writeFile(path.join(dir, 'notes.txt'), 'keep-me')
    // 同形态后缀的目录不是 atomicWrite 产物(unlink 目录报错即跳过),不能误删
    await fsp.mkdir(path.join(dir, 'subdir.tmp.1.2.abcdef'), { recursive: true })

    const removed = await sweepAtomicTmpResidue([dir])

    expect(removed).toBe(2)
    const left = await fsp.readdir(dir)
    expect(left).toContain('agents.user.yaml')
    expect(left).toContain('notes.txt')
    expect(left).toContain('subdir.tmp.1.2.abcdef')
    expect(left).not.toContain('agents.user.yaml.tmp.1234.1788562215471.bpxom5')
  })

  it('跳过同 pid 的 tmp(boot 期在途写入,如 settings 频道迁移防抖落盘)', async () => {
    const dir = await makeDir()
    // 当前进程 pid 形态的 tmp = 可能正在写入,清扫不得删除
    const inFlight = `settings.json.tmp.${process.pid}.1789224496993.bpwe6k`
    await fsp.writeFile(path.join(dir, inFlight), 'x')

    const removed = await sweepAtomicTmpResidue([dir])

    expect(removed).toBe(0)
    const left = await fsp.readdir(dir)
    expect(left).toContain(inFlight)
  })

  it('目录不存在 → 返回 0 不抛出(首次运行场景)', async () => {
    const removed = await sweepAtomicTmpResidue([path.join(fileTmpDir(), 'ea-nonexistent-xyz')])
    expect(removed).toBe(0)
  })

  it('atomicWrite 正常完成后不留 tmp', async () => {
    const dir = await makeDir()
    await atomicWrite(path.join(dir, 'settings.json'), '{"a":1}')
    const left = await fsp.readdir(dir)
    expect(left).toEqual(['settings.json'])
    expect(await fsp.readFile(path.join(dir, 'settings.json'), 'utf-8')).toBe('{"a":1}')
  })
})

describe('atomicWrite — ENOENT 重试防呆', () => {
  it('父目录反复消失时有限重试后抛错,而非无限递归', async () => {
    const dir = await makeDir()
    // 模拟"父目录被并发清理且重建无效": mkdir 成功但目录立刻又消失,
    // open 永远 ENOENT。旧实现 attempt 不递增 → 无限递归挂死。
    const mkdirSpy = vi.spyOn(fsp, 'mkdir').mockResolvedValue(undefined)
    try {
      await expect(
        atomicWrite(path.join(dir, 'ghost-sub', 'settings.json'), '{"a":1}'),
      ).rejects.toMatchObject({ code: 'ENOENT' })
      // 首次 + 有限次重试; 上限宽松断言,核心是"会终止"
      expect(mkdirSpy.mock.calls.length).toBeLessThanOrEqual(8)
    } finally {
      mkdirSpy.mockRestore()
      await fsp.rm(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('父目录被清一次后重建成功 → 写入照常完成(既有语义回归锚)', async () => {
    const dir = await makeDir()
    const target = path.join(dir, 'sub', 'settings.json')
    let removed = false
    const mkdirSpy = vi.spyOn(fsp, 'mkdir').mockImplementation((async (
      p: Parameters<typeof fsp.mkdir>[0],
      o?: Parameters<typeof fsp.mkdir>[1],
    ) => {
      const r = await realMkdir(p, o)
      if (!removed) {
        removed = true
        await fsp.rm(path.join(dir, 'sub'), { recursive: true, force: true })
      }
      return r
    }) as typeof fsp.mkdir)
    try {
      await atomicWrite(target, '{"ok":true}')
      expect(await fsp.readFile(target, 'utf-8')).toBe('{"ok":true}')
    } finally {
      mkdirSpy.mockRestore()
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })
})
