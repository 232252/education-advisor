// =============================================================
// batch 146 — 关闭行为与托盘联动(close-behavior 原覆盖率 0%)
//
// 缺陷:closeBehavior='tray' 但托盘不可用时,询问框选「最小化到托盘」会
// ① 谎报"已在设置中为您启用最小化到托盘"(实际只写了 settings,没建托盘 ——
//    绕过 IPC 处理器里的 updateTray 联动,下次启动前都不会真的生效);
// ② 直接把应用退出(教师想要的是"后台继续跑",却丢了窗口);
// ③ 若勾了「记住选择」还把 closeBehavior 落成 'tray',之后每次关窗都先走
//    tray 分支失败再弹一次询问,教师每次多点一轮。
// 契约:能建托盘 → 隐藏窗口并记 'tray';建不成 → 如实告知、保持窗口、记 'ask'。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  quit: vi.fn(),
  getStatus: vi.fn(),
  getSettings: vi.fn(),
  update: vi.fn(),
  getTrayStatus: vi.fn(),
  updateTray: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { quit: mocks.quit },
  dialog: { showMessageBox: mocks.showMessageBox },
}))
vi.mock('../../src/main/services/channels/adapters/feishu/connection', () => ({
  feishuBotService: { getStatus: mocks.getStatus },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings, update: mocks.update },
}))
vi.mock('../../src/main/services/tray-service', () => ({
  getTrayStatus: mocks.getTrayStatus,
  updateTray: mocks.updateTray,
}))
vi.mock('../../src/main/bootstrap/state', () => ({
  mainState: { isQuitting: false },
}))

import { handleWindowClose } from '../../src/main/bootstrap/close-behavior'
import { mainState } from '../../src/main/bootstrap/state'

function makeWin() {
  return { hide: vi.fn() } as never
}

/** 让 dialog 立即 resolve 成给定响应 */
function dialogResolves(response: number, checkboxChecked = false): void {
  mocks.showMessageBox.mockResolvedValue({ response, checkboxChecked })
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(mainState as { isQuitting: boolean }).isQuitting = false
  mocks.getStatus.mockReturnValue({ status: 'disconnected' })
  mocks.getTrayStatus.mockReturnValue({ exists: false })
})

describe('handleWindowClose — 三种 closeBehavior', () => {
  it('isQuitting 短路: 不拦截、不弹框', () => {
    ;(mainState as { isQuitting: boolean }).isQuitting = true
    const event = { preventDefault: vi.fn() }
    handleWindowClose(makeWin(), event as never)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(mocks.showMessageBox).not.toHaveBeenCalled()
  })

  it('tray + 托盘可用: 拦截并隐藏窗口,不退出', () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'tray' } })
    mocks.getTrayStatus.mockReturnValue({ exists: true })
    const win = makeWin()
    const event = { preventDefault: vi.fn() }
    handleWindowClose(win, event as never)
    expect(event.preventDefault).toHaveBeenCalled()
    expect((win as unknown as { hide: ReturnType<typeof vi.fn> }).hide).toHaveBeenCalled()
    expect(mocks.quit).not.toHaveBeenCalled()
  })

  it('tray + 托盘缺失: 回退到询问框(不隐藏,应用不会"消失")', () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'tray' } })
    mocks.getTrayStatus.mockReturnValue({ exists: false })
    dialogResolves(2)
    const win = makeWin()
    const event = { preventDefault: vi.fn() }
    handleWindowClose(win, event as never)
    expect(event.preventDefault).toHaveBeenCalled()
    expect((win as unknown as { hide: ReturnType<typeof vi.fn> }).hide).not.toHaveBeenCalled()
    expect(mocks.showMessageBox).toHaveBeenCalled()
  })

  it('exit + 机器人未运行: 直接退出', () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'exit' } })
    const event = { preventDefault: vi.fn() }
    handleWindowClose(makeWin(), event as never)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(mocks.quit).toHaveBeenCalled()
    expect((mainState as { isQuitting: boolean }).isQuitting).toBe(true)
  })

  it('exit + 机器人运行中: 弹确认,取消则不退出', async () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'exit' } })
    mocks.getStatus.mockReturnValue({ status: 'connected' })
    dialogResolves(2)
    handleWindowClose(makeWin(), { preventDefault: vi.fn() } as never)
    await flush()
    expect(mocks.showMessageBox).toHaveBeenCalled()
    expect(mocks.quit).not.toHaveBeenCalled()
    expect((mainState as { isQuitting: boolean }).isQuitting).toBe(false)
  })

  it('exit + 机器人运行中 + 选「仍然退出」: 退出', async () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'exit' } })
    mocks.getStatus.mockReturnValue({ status: 'connecting' })
    dialogResolves(1)
    handleWindowClose(makeWin(), { preventDefault: vi.fn() } as never)
    await flush()
    expect(mocks.quit).toHaveBeenCalled()
  })
})

describe('最小化到托盘 — 以实际结果为准(不再谎报)', () => {
  it('托盘可当场补建成功: 隐藏窗口 + 记 tray', async () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'ask' } })
    mocks.getTrayStatus
      // 第一次: 询问分支里补建前 — 不存在
      .mockReturnValueOnce({ exists: false })
      // 补建后 — 存在
      .mockReturnValue({ exists: true })
    dialogResolves(0, true)
    const win = makeWin()
    handleWindowClose(win, { preventDefault: vi.fn() } as never)
    await flush()
    expect(mocks.updateTray).toHaveBeenCalledWith(true)
    expect((win as unknown as { hide: ReturnType<typeof vi.fn> }).hide).toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith('general.closeBehavior', 'tray')
    expect(mocks.quit).not.toHaveBeenCalled()
  })

  it('托盘补建失败: 如实提示、保持窗口、记 ask(不记 tray 造成每轮多弹一次)', async () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'ask' } })
    mocks.getTrayStatus.mockReturnValue({ exists: false })
    dialogResolves(0, true)
    const win = makeWin()
    handleWindowClose(win, { preventDefault: vi.fn() } as never)
    await flush()
    // 第二次 dialog 是"无法最小化到托盘"的如实告知
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(2)
    const infoCall = mocks.showMessageBox.mock.calls[1]?.[1] as { message?: string } | undefined
    expect(infoCall?.message).not.toContain('已为您启用')
    expect((win as unknown as { hide: ReturnType<typeof vi.fn> }).hide).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith('general.closeBehavior', 'ask')
    expect(mocks.quit).not.toHaveBeenCalled()
  })

  it('不勾「记住选择」时不写 closeBehavior', async () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'ask' } })
    mocks.getTrayStatus.mockReturnValue({ exists: true })
    dialogResolves(0, false)
    handleWindowClose(makeWin(), { preventDefault: vi.fn() } as never)
    await flush()
    expect(mocks.update).not.toHaveBeenCalledWith('general.closeBehavior', expect.anything())
  })

  it('选「直接退出」+ 勾记住: 记 exit 并退出', async () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'ask' } })
    dialogResolves(1, true)
    handleWindowClose(makeWin(), { preventDefault: vi.fn() } as never)
    await flush()
    expect(mocks.update).toHaveBeenCalledWith('general.closeBehavior', 'exit')
    expect(mocks.quit).toHaveBeenCalled()
  })

  it('选「取消」: 既不退出也不改设置', async () => {
    mocks.getSettings.mockReturnValue({ general: { closeBehavior: 'ask' } })
    dialogResolves(2, true)
    handleWindowClose(makeWin(), { preventDefault: vi.fn() } as never)
    await flush()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.quit).not.toHaveBeenCalled()
  })
})
