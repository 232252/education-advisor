// =============================================================
// batch 254 — privacy 处理器:CLI 在 data 里报的失败要变成失败信封
//
// 缺陷形态:EAA CLI 对 privacy 子命令失败时仍退出码 0 + success:true,错误信息在 data 里以 "❌" 开头。
// 主进程在 init / load 里就地认得这个标记(决定不缓存密码),却把原信封原样交给渲染层 ——
// 渲染层只看 success:密码错误时界面显示「已解锁」、密码框清空、映射表不出现,也没有任何报错。
// list / add / dryrun / backup 同样把原信封交出去。
// 契约:凡是 CLI 报了失败,处理器一律回 { success:false, data: <去掉标记的消息> }。
// =============================================================

import * as IPC from '@shared/ipc-channels'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  setPw: vi.fn(),
  hasPw: vi.fn(() => false),
  clearPw: vi.fn(),
  invalidate: vi.fn(),
  epoch: 0,
  getEpoch: vi.fn(() => 0),
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\tmp-ea-privacy-handlers-test' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: {
    execute: mocks.execute,
    setPrivacyPassword: mocks.setPw,
    hasPrivacyPassword: mocks.hasPw,
    clearPrivacyPassword: mocks.clearPw,
    getPrivacyPasswordEpoch: mocks.getEpoch,
  },
}))

vi.mock('../../src/main/services/agent/privacy-guard', () => ({
  invalidatePrivacyGuardCache: mocks.invalidate,
}))

import { invokeRegisteredHandler } from '../../src/main/ipc/handle'
import { registerPrivacyMaskingHandlers } from '../../src/main/ipc/privacy/masking-handlers'
import { registerPrivacySessionHandlers } from '../../src/main/ipc/privacy/session-handlers'
import { normalizeCliResult, cliFailureMessage } from '../../src/main/utils/cli-result'

const event = {} as never
const backupPath = path.resolve('backup/privacy.bak')
type Envelope = { success: boolean; data?: unknown; error?: string }

const CLI_FAILURE = { success: true, data: '❌ 密码错误或隐私库损坏', stderr: '', exitCode: 0 }
const CLI_SUCCESS = { success: true, data: '✅ 已加载', stderr: '', exitCode: 0 }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.epoch = 0
  mocks.getEpoch.mockImplementation(() => mocks.epoch)
  mocks.hasPw.mockReturnValue(false)
  registerPrivacySessionHandlers()
  registerPrivacyMaskingHandlers()
})

describe('privacy:init / privacy:load — CLI 报失败', () => {
  it('密码错误:回失败信封(带消息),且不缓存密码', async () => {
    mocks.execute.mockResolvedValue(CLI_FAILURE)
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, [
      'correct-horse',
    ])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toBe('密码错误或隐私库损坏')
    expect(String(r.error ?? r.data)).not.toContain('❌')
    expect(mocks.setPw).not.toHaveBeenCalled()
  })

  it('init 失败同样回失败信封、不缓存密码', async () => {
    mocks.execute.mockResolvedValue(CLI_FAILURE)
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_INIT, event, [
      'correct-horse',
      true,
    ])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toBe('密码错误或隐私库损坏')
    expect(mocks.setPw).not.toHaveBeenCalled()
  })

  it('init 执行期间发生 lock 时不重新缓存密码', async () => {
    mocks.execute.mockImplementationOnce(async () => {
      mocks.epoch += 1
      return CLI_SUCCESS
    })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_INIT, event, ['correct-horse', true])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toContain('隐私引擎状态已变化')
    expect(mocks.setPw).not.toHaveBeenCalled()
  })

  it('load 执行期间发生 lock 时不重新缓存密码', async () => {
    mocks.execute.mockImplementationOnce(async () => {
      mocks.epoch += 1
      return CLI_SUCCESS
    })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, ['correct-horse'])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toContain('隐私引擎状态已变化')
    expect(mocks.setPw).not.toHaveBeenCalled()
  })

  it('真正成功:原样返回并缓存密码(不回归)', async () => {
    mocks.execute.mockResolvedValue(CLI_SUCCESS)
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, [
      'correct-horse',
    ])) as Envelope
    expect(r).toEqual(CLI_SUCCESS)
    expect(mocks.setPw).toHaveBeenCalledWith('correct-horse')
    expect(mocks.invalidate).toHaveBeenCalled()
  })

  it('同密码并发 load 均成功，不误报状态变化', async () => {
    let currentPassword: string | undefined
    mocks.hasPw.mockImplementation((candidate?: string) =>
      candidate === undefined ? currentPassword !== undefined : currentPassword === candidate,
    )
    mocks.setPw.mockImplementation((password: string) => {
      if (currentPassword === password) return
      currentPassword = password
      mocks.epoch += 1
    })
    const pending: Array<(value: unknown) => void> = []
    mocks.execute.mockImplementation(
      () => new Promise((resolve) => pending.push(resolve)),
    )

    const first = invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, ['correct-horse'])
    const second = invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, ['correct-horse'])
    expect(pending).toHaveLength(2)
    pending[0](CLI_SUCCESS)
    expect(((await first) as Envelope).success).toBe(true)
    pending[1](CLI_SUCCESS)
    expect(((await second) as Envelope).success).toBe(true)
    expect(currentPassword).toBe('correct-horse')
    expect(mocks.epoch).toBe(1)
  })

  it('不同密码并发 load 时，后完成者不能覆盖新密码', async () => {
    let currentPassword: string | undefined
    mocks.hasPw.mockImplementation((candidate?: string) =>
      candidate === undefined ? currentPassword !== undefined : currentPassword === candidate,
    )
    mocks.setPw.mockImplementation((password: string) => {
      if (currentPassword === password) return
      currentPassword = password
      mocks.epoch += 1
    })
    const pending: Array<(value: unknown) => void> = []
    mocks.execute.mockImplementation(
      () => new Promise((resolve) => pending.push(resolve)),
    )

    const first = invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, ['old-password'])
    const second = invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, ['new-password'])
    pending[1](CLI_SUCCESS)
    expect(((await second) as Envelope).success).toBe(true)
    pending[0](CLI_SUCCESS)
    const stale = (await first) as Envelope
    expect(stale.success).toBe(false)
    expect(String(stale.data)).toContain('隐私引擎状态已变化')
    expect(currentPassword).toBe('new-password')
  })
})

describe('privacy:list / add / dryrun / backup — CLI 报失败', () => {
  beforeEach(() => {
    mocks.hasPw.mockReturnValue(true)
  })

  it('list 失败 → 失败信封', async () => {
    mocks.execute.mockResolvedValue(CLI_FAILURE)
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toBe('隐私映射加载失败')
  })

  it('add 失败 → 失败信封,且不作废脱敏守卫缓存(别名表没变)', async () => {
    mocks.execute.mockResolvedValue(CLI_FAILURE)
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_ADD, event, [
      'person',
      '张三',
    ])) as Envelope
    expect(r.success).toBe(false)
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })

  it('dryrun / backup 失败 → 失败信封', async () => {
    mocks.execute.mockResolvedValueOnce({
      success: false,
      data: 'partial-sensitive-output',
      stderr: 'secret-token',
      exitCode: 1,
    })
    const dry = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_DRYRUN, event, ['张三 13800000000'])) as Envelope
    expect(dry.success).toBe(false)
    expect(String(dry.data)).toBe('隐私预览失败')
    expect(String(dry.data)).not.toContain('partial-sensitive-output')

    mocks.execute.mockResolvedValueOnce(CLI_FAILURE)
    const bak = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_BACKUP, event, [
      backupPath,
    ])) as Envelope
    expect(bak.success).toBe(false)
  })

  it('dryrun 执行期间锁定后不返回脱敏结果', async () => {
    mocks.execute.mockImplementationOnce(async () => {
      mocks.epoch += 1
      return { success: true, data: 'partial-sensitive-output', stderr: '', exitCode: 0 }
    })
    const result = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_DRYRUN, event, ['张三'])) as Envelope
    expect(result.success).toBe(false)
    expect(String(result.data)).toContain('隐私引擎状态已变化')
    expect(String(result.data)).not.toContain('partial-sensitive-output')
  })

  it('桌面 backup 执行期间锁定后不返回备份结果', async () => {
    mocks.execute.mockImplementationOnce(async () => {
      mocks.epoch += 1
      return { success: true, data: 'partial-sensitive-output', stderr: '', exitCode: 0 }
    })
    const result = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_BACKUP, event, [
      backupPath,
    ])) as Envelope
    expect(result.success).toBe(false)
    expect(String(result.data)).toContain('隐私引擎状态已变化')
    expect(String(result.data)).not.toContain('partial-sensitive-output')
  })

  it('list 拒绝非字符串非法对象，不缓存密码', async () => {
    mocks.hasPw.mockReturnValue(false)
    mocks.execute.mockResolvedValue({ success: true, data: { entities: [] }, stderr: '', exitCode: 0 })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, ['correct-horse'])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toContain('隐私映射列表 JSON 格式异常')
    expect(mocks.setPw).not.toHaveBeenCalled()
  })

  it('list 空输出或警告文本不伪装成成功空列表', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: '', stderr: '', exitCode: 0 })
    const empty = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(empty.success).toBe(false)
    expect(String(empty.data)).toContain('隐私映射列表输出')

    mocks.execute.mockResolvedValue({ success: true, data: 'warning something happened', stderr: '', exitCode: 0 })
    const warning = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(warning.success).toBe(false)
    expect(String(warning.data)).toContain('隐私映射列表输出格式异常')
  })

  it('list 传密码但解析失败时不缓存密码', async () => {
    mocks.hasPw.mockReturnValue(false)
    mocks.execute.mockResolvedValue({ success: true, data: 'warning something happened', stderr: '', exitCode: 0 })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, ['correct-horse'])) as Envelope
    expect(r.success).toBe(false)
    expect(mocks.setPw).not.toHaveBeenCalled()
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'privacy',
      args: ['list'],
      jsonOutput: true,
      privacyPassword: 'correct-horse',
    })
  })

  it('list 传密码且解析成功后才缓存密码', async () => {
    mocks.hasPw.mockReturnValue(false)
    mocks.execute.mockResolvedValue({
      success: true,
      data: { mappings: [{ entityType: 'person', pseudonym: 'person_001', realName: '冒烟学生' }] },
      stderr: '',
      exitCode: 0,
    })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, ['correct-horse'])) as Envelope
    expect(r.success).toBe(true)
    expect(mocks.setPw).toHaveBeenCalledWith('correct-horse')
  })

  it.each([
    '张三\n李四',
    '张三\r李四',
    '张三\r\n李四',
    '张三\u0085李四',
    '张三\u000B李四',
    '张三\u000C李四',
    '张三\u2028李四',
    '张三\u2029李四',
  ])(
    'add 拒绝含换行的实体名，且不执行 CLI：%j',
    async (name) => {
      const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_ADD, event, ['person', name])) as Envelope
      expect(r.success).toBe(false)
      expect(mocks.execute).not.toHaveBeenCalled()
    },
  )

  it('list 执行期间发生 lock 时，解析成功也不重新缓存密码', async () => {
    mocks.hasPw.mockReturnValue(false)
    mocks.execute.mockImplementationOnce(async () => {
      mocks.epoch += 1
      return {
        success: true,
        data: { mappings: [{ entityType: 'person', pseudonym: 'person_001', realName: '冒烟学生' }] },
        stderr: '',
        exitCode: 0,
      }
    })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, ['correct-horse'])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toContain('隐私引擎状态已变化')
    expect(mocks.setPw).not.toHaveBeenCalled()
  })

  it('list 首次执行后版本变化时不回退、不返回失败数据', async () => {
    mocks.execute.mockImplementationOnce(async () => {
      mocks.epoch += 1
      return { success: false, data: 'partial-sensitive-output', stderr: '[EAA_BAD_JSON]', exitCode: 0 }
    })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toContain('隐私引擎状态已变化')
    expect(String(r.data)).not.toContain('partial-sensitive-output')
    expect(mocks.execute).toHaveBeenCalledTimes(1)
  })

  it('list 回退失败且版本变化时不返回部分失败数据', async () => {
    mocks.execute
      .mockResolvedValueOnce({ success: false, data: null, stderr: '[EAA_BAD_JSON]', exitCode: 0 })
      .mockImplementationOnce(async () => {
        mocks.epoch += 1
        return { success: false, data: 'partial-sensitive-output', stderr: 'timeout', exitCode: 1 }
      })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(r.success).toBe(false)
    expect(String(r.data)).toContain('隐私引擎状态已变化')
    expect(String(r.data)).not.toContain('partial-sensitive-output')
  })

  it('list 非零退出即使带 EAA_BAD_JSON 也不回退旧文本', async () => {
    mocks.execute.mockResolvedValue({
      success: false,
      data: null,
      stderr: '[EAA_BAD_JSON]',
      exitCode: 1,
    })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(r.success).toBe(false)
    expect(mocks.execute).toHaveBeenCalledTimes(1)
  })

  it('list 优先解析 Rust JSON 输出', async () => {
    mocks.execute.mockResolvedValue({
      success: true,
      data: { mappings: [{ entityType: 'person', pseudonym: 'person_001', realName: '冒烟学生' }] },
      stderr: '',
      exitCode: 0,
    })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(r).toMatchObject({
      success: true,
      data: [{ entityType: 'person', pseudonym: 'person_001', realName: '冒烟学生', createdAt: 0 }],
    })
    expect(mocks.execute).toHaveBeenCalledTimes(1)
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'privacy',
      args: ['list'],
      jsonOutput: true,
    })
  })

  it('旧二进制 JSON 解析失败时回退严格文本表', async () => {
    mocks.execute
      .mockResolvedValueOnce({ success: false, data: null, stderr: '[EAA_BAD_JSON]', exitCode: 0 })
      .mockResolvedValueOnce({
        success: true,
        data: '类型     化名           真名\n----------------------------------------\nperson person_001   冒烟学生\n共 1 个',
        stderr: '',
        exitCode: 0,
      })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(r).toMatchObject({
      success: true,
      data: [{ entityType: 'person', pseudonym: 'person_001', realName: '冒烟学生', createdAt: 0 }],
    })
    expect(mocks.execute).toHaveBeenNthCalledWith(1, {
      command: 'privacy',
      args: ['list'],
      jsonOutput: true,
    })
    expect(mocks.execute).toHaveBeenNthCalledWith(2, {
      command: 'privacy',
      args: ['list'],
      jsonOutput: false,
    })
  })
})

describe('cli-result — 共用的识别件', () => {
  it('data 以 ❌ 开头才算 CLI 报失败;给出去掉标记的消息', () => {
    expect(cliFailureMessage({ data: '❌ 密码错误' })).toBe('密码错误')
    expect(cliFailureMessage({ data: '  ❌  密码错误  ' })).toBe('密码错误')
    expect(cliFailureMessage({ data: '✅ 已加载' })).toBeNull()
    expect(cliFailureMessage({ data: { entities: [] } })).toBeNull()
    expect(cliFailureMessage({ data: null })).toBeNull()
    expect(cliFailureMessage({})).toBeNull()
  })

  it('没报失败的结果原对象返回;报了的转成失败信封并保留其余字段', () => {
    const ok = { success: true, data: '✅ ok', stderr: '', exitCode: 0 }
    expect(normalizeCliResult(ok)).toBe(ok)
    const bad = normalizeCliResult(CLI_FAILURE)
    expect(bad).toEqual({
      success: false,
      data: '密码错误或隐私库损坏',
      error: '密码错误或隐私库损坏',
      stderr: '',
      exitCode: 0,
    })
  })

  it('本来就是失败的结果不动', () => {
    const failed = { success: false, data: 'x', stderr: 'boom', exitCode: 1 }
    expect(normalizeCliResult(failed)).toBe(failed)
  })
})
