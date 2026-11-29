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
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  setPw: vi.fn(),
  hasPw: vi.fn(() => false),
  clearPw: vi.fn(),
  invalidate: vi.fn(),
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
type Envelope = { success: boolean; data?: unknown; error?: string }

const CLI_FAILURE = { success: true, data: '❌ 密码错误或隐私库损坏', stderr: '', exitCode: 0 }
const CLI_SUCCESS = { success: true, data: '✅ 已加载', stderr: '', exitCode: 0 }

beforeEach(() => {
  vi.clearAllMocks()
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

  it('真正成功:原样返回并缓存密码(不回归)', async () => {
    mocks.execute.mockResolvedValue(CLI_SUCCESS)
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LOAD, event, [
      'correct-horse',
    ])) as Envelope
    expect(r).toEqual(CLI_SUCCESS)
    expect(mocks.setPw).toHaveBeenCalledWith('correct-horse')
    expect(mocks.invalidate).toHaveBeenCalled()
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
    expect(String(r.data)).toBe('密码错误或隐私库损坏')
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
    mocks.execute.mockResolvedValue(CLI_FAILURE)
    const dry = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_DRYRUN, event, ['张三 13800000000'])) as Envelope
    expect(dry.success).toBe(false)
    const bak = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_BACKUP, event, [
      'D:\\backup\\privacy.bak',
    ])) as Envelope
    expect(bak.success).toBe(false)
  })

  it('list 成功时原样返回(不回归)', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: { entities: [] }, stderr: '', exitCode: 0 })
    const r = (await invokeRegisteredHandler(IPC.IPC_PRIVACY_LIST, event, [])) as Envelope
    expect(r).toEqual({ success: true, data: { entities: [] }, stderr: '', exitCode: 0 })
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
