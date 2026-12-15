// =============================================================
// GettingStartedCard — 首页的「开始使用」卡
//
// 缺陷形态(2026-12-15, 214 真机):全新安装、跳过引导之后,首页只剩一排 0——
// 没有任何地方告诉新用户「名单去「学生」页导入」「模型去「模型」页配置」,
// 教师转述成「首页说什么什么表没有导入」。
// 契约:
//  ① 没有班级 → 画「还没有学生名单」+「去导入」; 没配模型 → 画「还没有配置模型」+「去配置」;
//     做完哪项消哪项, 两样都齐了整张卡不画;
//  ② 清单还没回来(首次启动在解压运行组件): 先不画模型那一行, 不凭空说没配;
//     清单查失败 → 当作没配(查不出来不等于配好了);
//  ③ 「不再提示」记在 localStorage, 之后不再画;
//  ④ 紧凑布局下按钮带 40px 的最小高度(只钉类名)。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const navigate = vi.fn()
const layoutState = vi.hoisted(() => ({ compact: false }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layoutState.compact,
}))
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => navigate }
})

import {
  GETTING_STARTED_DISMISSED_KEY,
  GettingStartedCard,
} from '../../../../src/renderer/pages/Dashboard/components/GettingStartedCard'

const listProvidersMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  layoutState.compact = false
  navigate.mockReset()
  listProvidersMock.mockReset()
  ;(window as unknown as { api: unknown }).api = { ai: { listProviders: listProvidersMock } }
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { api?: unknown }).api
})

const card = () => screen.queryByTestId('getting-started')
const keyed = [{ id: 'openai', name: 'OpenAI', hasApiKey: true, supportsOAuth: false, modelCount: 1 }]
const unkeyed = [{ id: 'deepseek', name: 'DeepSeek', hasApiKey: false, supportsOAuth: false, modelCount: 3 }]
/** 让已经 settle 的 promise 的 then 跑完 */
const actFlush = () =>
  act(async () => {
    await Promise.resolve()
  })

describe('GettingStartedCard — 画什么', () => {
  it('没有班级、没配模型: 两行都画, 各带去做的按钮', async () => {
    listProvidersMock.mockResolvedValue(unkeyed)
    render(<GettingStartedCard classCount={0} />)

    expect(await screen.findByText('还没有配置模型')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '开始使用' })).toBeTruthy()
    expect(screen.getByText('还没有学生名单')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '去导入' }))
    expect(navigate).toHaveBeenLastCalledWith('/students')
    fireEvent.click(screen.getByRole('button', { name: '去配置' }))
    expect(navigate).toHaveBeenLastCalledWith('/models')
  })

  it('已有班级: 名单那一行不画, 模型那一行还在', async () => {
    listProvidersMock.mockResolvedValue(unkeyed)
    render(<GettingStartedCard classCount={2} />)

    expect(await screen.findByText('还没有配置模型')).toBeTruthy()
    expect(screen.queryByText('还没有学生名单')).toBeNull()
  })

  it('已配模型: 模型那一行不画, 名单那一行还在', async () => {
    listProvidersMock.mockResolvedValue(keyed)
    render(<GettingStartedCard classCount={0} />)

    await waitFor(() => expect(listProvidersMock).toHaveBeenCalledTimes(1))
    await actFlush()
    expect(screen.getByText('还没有学生名单')).toBeTruthy()
    expect(screen.queryByText('还没有配置模型')).toBeNull()
  })

  it('两样都齐了: 整张卡不画', async () => {
    listProvidersMock.mockResolvedValue(keyed)
    render(<GettingStartedCard classCount={2} />)
    await waitFor(() => expect(listProvidersMock).toHaveBeenCalledTimes(1))
    await actFlush()
    expect(card()).toBeNull()
  })

  it('清单还没回来: 先只画名单那一行, 不凭空说没配模型', async () => {
    listProvidersMock.mockReturnValue(new Promise(() => {}))
    render(<GettingStartedCard classCount={0} />)

    expect(screen.getByText('还没有学生名单')).toBeTruthy()
    await actFlush()
    expect(screen.queryByText('还没有配置模型')).toBeNull()
  })

  it('清单查失败(失败信封 / 抛错): 当作没配, 模型那一行照画', async () => {
    listProvidersMock.mockResolvedValue({ success: false, error: '模型运行组件没有准备好：x' })
    render(<GettingStartedCard classCount={0} />)
    expect(await screen.findByText('还没有配置模型')).toBeTruthy()

    cleanup()
    listProvidersMock.mockRejectedValue(new Error('WebUI connection closed'))
    render(<GettingStartedCard classCount={0} />)
    expect(await screen.findByText('还没有配置模型')).toBeTruthy()
  })
})

describe('GettingStartedCard — 不再提示', () => {
  it('点「不再提示」: 卡收起, 记在 localStorage; 下次进来不再画', async () => {
    listProvidersMock.mockResolvedValue(unkeyed)
    render(<GettingStartedCard classCount={0} />)
    expect(await screen.findByText('还没有配置模型')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '不再提示' }))
    expect(card()).toBeNull()
    expect(localStorage.getItem(GETTING_STARTED_DISMISSED_KEY)).toBe('1')

    cleanup()
    render(<GettingStartedCard classCount={0} />)
    expect(card()).toBeNull()
  })

  it('localStorage 写不进去时: 这一次仍收起, 不抛错', async () => {
    listProvidersMock.mockResolvedValue(unkeyed)
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    render(<GettingStartedCard classCount={0} />)
    expect(await screen.findByText('还没有配置模型')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '不再提示' }))
    expect(card()).toBeNull()
    setItem.mockRestore()
  })
})

describe('GettingStartedCard — 接线与紧凑布局', () => {
  it('手机: 三个按钮带 40px 的最小高度, 桌面上不带', async () => {
    layoutState.compact = true
    listProvidersMock.mockResolvedValue(unkeyed)
    render(<GettingStartedCard classCount={0} />)
    await screen.findByText('还没有配置模型')
    for (const name of ['去导入', '去配置', '不再提示']) {
      expect(screen.getByRole('button', { name }).className).toMatch(/\bmin-h-10\b/)
    }
    expect(card()?.className).not.toMatch(/(^|\s)hidden(\s|$)/)
  })

  it('DashboardPage: 卡接在失败条下面, 班级数来自仪表盘已加载的班级名单, 点刷新时重查模型', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../../../src/renderer/pages/Dashboard/DashboardPage.tsx'),
      'utf8',
    )
    const wired = '<GettingStartedCard classCount={classList.length} refreshKey={memoRefreshKey} />'
    expect(src).toContain(wired)
    // 失败条在前(加载失败是更急的事), 卡在它后面、两种镜头的正文之前
    const banner = src.indexOf('<LoadFailedBanner errors={allErrors} onRetry={handleRefresh} />')
    const cardAt = src.indexOf(wired)
    const body = src.indexOf('{isGrades ? (')
    expect(banner).toBeGreaterThan(0)
    expect(cardAt).toBeGreaterThan(banner)
    expect(body).toBeGreaterThan(cardAt)
  })
})
