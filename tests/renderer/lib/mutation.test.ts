// =============================================================
// runIpcMutation 扩展选项测试 — 函数式 failMsg / catchMsg / catchLog / failLog / setBusy
// 语义基线: 每个选项都源自真实迁移站点的原行为(见 lib/mutation.ts 头注释)
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runIpcMutation } from '../../../src/renderer/lib/mutation'
import { toast } from '../../../src/renderer/stores/toastStore'

const envelope = (success: boolean, error?: string) => ({ success, error })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('runIpcMutation 扩展选项', () => {
  it('failMsg 函数: 收到整个 result,可强制固定文案(不透出 error)', async () => {
    const spy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const ok = await runIpcMutation(() => Promise.resolve(envelope(false, 'boom')), {
      failMsg: () => '固定失败',
    })
    expect(ok).toBe(false)
    expect(spy).toHaveBeenCalledWith('固定失败')
  })

  it('failMsg 字符串: error 优先,空 error 才落兜底', async () => {
    const spy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    await runIpcMutation(() => Promise.resolve(envelope(false, 'boom')), { failMsg: '兜底' })
    expect(spy).toHaveBeenCalledWith('boom')
    await runIpcMutation(() => Promise.resolve(envelope(false)), { failMsg: '兜底' })
    expect(spy).toHaveBeenCalledWith('兜底')
  })

  it('catchMsg: 缺省 errText / 字符串固定 / 函数自定义', async () => {
    const spy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    await runIpcMutation(() => Promise.reject(new Error('ipc down')))
    expect(spy).toHaveBeenLastCalledWith('ipc down')
    await runIpcMutation(() => Promise.reject(new Error('x')), { catchMsg: '固定异常' })
    expect(spy).toHaveBeenLastCalledWith('固定异常')
    await runIpcMutation(() => Promise.reject(new Error('x')), {
      catchMsg: (err) => `下载异常: ${String((err as Error).message)}`,
    })
    expect(spy).toHaveBeenLastCalledWith('下载异常: x')
  })

  it('catchLog/failLog: 保留原 console.error 行为与参数形态', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(toast, 'error').mockImplementation(() => '')
    await runIpcMutation(() => Promise.reject(new Error('e1')), { catchLog: '[Scope] failed:' })
    expect(errSpy).toHaveBeenCalledWith('[Scope] failed:', expect.any(Error))
    await runIpcMutation(() => Promise.resolve(envelope(false, 'why')), { failLog: '[Scope] rejected:' })
    expect(errSpy).toHaveBeenCalledWith('[Scope] rejected:', 'why')
  })

  it('setBusy: 调用前置 true,成败皆复位 false', async () => {
    vi.spyOn(toast, 'error').mockImplementation(() => '')
    const busy: boolean[] = []
    const setBusy = (v: boolean) => busy.push(v)
    await runIpcMutation(() => Promise.resolve(envelope(true)), { setBusy })
    await runIpcMutation(() => Promise.reject(new Error('x')), { setBusy })
    await runIpcMutation(() => Promise.resolve(envelope(false)), { setBusy })
    expect(busy).toEqual([true, false, true, false, true, false])
  })

  it('onOk 收到完整 result(可读取 data 等附加字段)', async () => {
    const onOk = vi.fn()
    const ok = await runIpcMutation(() => Promise.resolve({ success: true, data: 'x.wav' }), { onOk })
    expect(ok).toBe(true)
    expect(onOk).toHaveBeenCalledWith({ success: true, data: 'x.wav' })
  })

  // 防呆: 操作已成功,onOk(刷新列表等)抛错不得落 catch 报"失败"并返 false —
  // 否则用户以为没保存而重复提交。onOk 异常只记日志,成功语义不变。
  it('onOk 抛错: 仍返回 true 且不 toast 失败(只记日志)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const ok = await runIpcMutation(() => Promise.resolve(envelope(true)), {
      onOk: () => {
        throw new Error('refresh blew up')
      },
    })
    expect(ok).toBe(true)
    expect(toastSpy).not.toHaveBeenCalled()
    expect(errSpy).toHaveBeenCalled()
  })

  it('onOk 异步拒绝同样不改成功语义', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const ok = await runIpcMutation(() => Promise.resolve(envelope(true)), {
      onOk: async () => {
        throw new Error('async refresh blew up')
      },
    })
    expect(ok).toBe(true)
    expect(toastSpy).not.toHaveBeenCalled()
  })
})

// batch192: 失败提示不得为空 —— 信封失败但 error 缺失(或 failMsg 函数返回空串)时,
// 原实现 toast.error('') 弹出一个没有文字的红色提示,教师不知道发生了什么。
describe('runIpcMutation 失败提示兜底', () => {
  it('信封失败且无 error 文案: 回落"操作失败"(缺陷形态: 空 toast)', async () => {
    const spy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const ok = await runIpcMutation(() => Promise.resolve(envelope(false)))
    expect(ok).toBe(false)
    const text = String(spy.mock.calls[0]?.[0] ?? '')
    expect(text.trim().length).toBeGreaterThan(0)
    expect(text).toContain('操作失败')
  })

  it('failMsg 函数返回空白串: 同样回落默认文案', async () => {
    const spy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    await runIpcMutation(() => Promise.resolve(envelope(false, 'x')), { failMsg: () => '   ' })
    expect(String(spy.mock.calls[0]?.[0] ?? '')).toContain('操作失败')
  })

  it('有 error 文案时不被默认文案覆盖(回归锚)', async () => {
    const spy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    await runIpcMutation(() => Promise.resolve(envelope(false, '磁盘已满')))
    expect(spy).toHaveBeenCalledWith('磁盘已满')
  })
})