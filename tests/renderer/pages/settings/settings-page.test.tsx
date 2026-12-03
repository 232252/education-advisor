// =============================================================
// SettingsPage — 页面级冒烟与关键契约测试
// 覆盖: 加载态→渲染各 Section、settings.get 失败的错误态+重试、
//       语言切换写入 general.language、重置确认弹窗流、
//       连接中心展开后是 IM 插件入口和数据同步
// getAPI 用深度自动 mock(任意属性链返回可调用节点,默认
// resolve {success:true,data:[]}),仅对少数方法给精确 override。
// =============================================================

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const overrides: Record<string, unknown> = {}

/** 深度自动 API: 任意属性链返回可调用节点。
 *  方法的返回值是「可调用 thenable」: 既可作 effect cleanup 函数(unsub),
 *  又可 await 得到 {success:true,data:[]} — 两种消费形态都不会炸。 */
const OK = { success: true, data: [], message: '' }
function makeCallableThenable(): any {
  const ret: any = () => undefined
  ret.then = (onRes: (v: unknown) => unknown, onRej?: (e: unknown) => unknown) =>
    Promise.resolve(OK).then(onRes, onRej)
  return ret
}
function autoApi(memo = new Map<PropertyKey, unknown>()): any {
  const fn: any = vi.fn(() => makeCallableThenable())
  return new Proxy(fn, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (prop === 'then' || prop === 'catch' || prop === 'finally') return undefined
      if (!memo.has(prop)) memo.set(prop, autoApi(new Map()))
      return memo.get(prop)
    },
    apply(target) {
      return target()
    },
  })
}

const api = autoApi()
// 关键 override(必须的精确行为)
api.settings.get = vi.fn(async () => ({}))
api.settings.set = vi.fn(async () => ({ success: true }))
api.settings.reset = vi.fn(async () => ({ success: true }))
api.feishu.onBotStatusUpdate = vi.fn(() => () => {})
api.feishu.botStatus = vi.fn(async () => null)
api.sys.onUpdateProgress = vi.fn(() => () => {})
api.sys.getVersion = vi.fn(async () => '0.0.0-test')
api.sys.getRuntimeVersions = vi.fn(async () => ({
  dsh: '0.2.2-rc.1',
  dshIm: '5.10.0',
  electron: '45.0.0',
}))
api.sys.checkUpdate = vi.fn(async () => ({ hasUpdate: false, currentVersion: '0', latestVersion: '0' }))
api.eaa.doctor = vi.fn(async () => ({ healthy: true, passed: 0, failed: 0, issues: [] }))
api.eaa.validate = vi.fn(async () => ({ valid: true, total_events: 0, errors: [], warnings: [] }))
api.log.list = vi.fn(async () => ({ success: true, data: [] }))
api.memory.list = vi.fn(async () => ({ success: true, data: [] }))
api.backup.listAuto = vi.fn(async () => ({ success: true, data: [] }))
// channels.list 必须返回数组(深度自动 mock 返回 {success,data} 对象,
// 会让 ChannelsSection 的 instances.map 崩掉),给精确 override
api.channels.list = vi.fn(async () => [])
api.channels.onStatusUpdate = vi.fn(() => () => {})
// 连接中心在设置页里直接嵌入 dsh-im 面板:宿主就绪、iframe 正常加载
api.dshIm.open = vi.fn(async () => ({ ok: true, url: '/im/' }))
api.dshIm.stop = vi.fn(async () => ({ ok: true }))
api.dshIm.onProgress = vi.fn(() => () => {})
api.dshIm.onClosed = vi.fn(() => () => {})
void overrides

const mocks = vi.hoisted(() => ({ setLang: vi.fn(() => Promise.resolve()) }))
// t 必须是稳定引用 — 页面的 loadSettings useCallback([t]),身份一变 effect
// 就重跑(死循环式刷新)。mock 返回模块级同一个函数。
const stableT = vi.hoisted(() => {
  const DICT: Record<string, string> = {
    'settings.section.general': '通用',
    'settings.section.chat': '对话',
    'settings.section.channels': '连接中心',
    'settings.channels.datasource.title': '数据源集成',
    'settings.section.mcp': 'MCP 集成',
    'settings.section.data': '数据与备份',
    'settings.section.logs': '日志查看',
    'settings.section.about': '关于',
    'common.loading': '加载中...',
    'common.retry': '重试',
    'settings.reset': '恢复默认',
    'settings.language.zh': '中文',
  }
  const t = (key: string, fallback?: unknown) =>
    DICT[key] ?? (typeof fallback === 'string' ? fallback : key)
  // 与真实 tr 一致：字典/兜底文案 + {name} 占位符替换
  const tr = (key: string, vars: Record<string, string | number>, fallback?: string) => {
    let out = DICT[key] ?? fallback ?? key
    for (const [name, value] of Object.entries(vars ?? {})) {
      out = out.replaceAll(`{${name}}`, String(value))
    }
    return out
  }
  return { t, tr }
})
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: stableT.t, lang: 'zh' }),
  tr: stableT.tr,
  // ConfirmDialog 等共享组件用模块级 t 提供默认文案
  t: stableT.t,
  setLang: mocks.setLang,
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => api,
  errText: (e: unknown) => String(e),
}))

import { Component, type ReactNode } from 'react'
class DumpBoundary extends Component<{ children: ReactNode }, { err: Error | null }> {
  state = { err: null as Error | null }
  componentDidCatch(err: Error, info: { componentStack?: string }) {
    console.log('--- COMPONENT STACK ---')
    console.log(info.componentStack)
    this.state = { err }
  }
  static getDerivedStateFromError(err: Error) {
    return { err }
  }
  render() {
    if (this.state.err) return createElement('div', null, 'BOUNDARY')
    return this.props.children
  }
}

import { SettingsPage } from '../../../../src/renderer/pages/Settings/SettingsPage'
import {
  setWebUiCapabilities,
  setWebUiRuntime,
} from '../../../../src/renderer/lib/runtime-env'

// Section 组件经 useLocation 做锚点揭示(#connection/#webui),需要 Router 上下文
// (真实应用挂在 HashRouter 下);统一经 renderPage 包 MemoryRouter。
import { MemoryRouter } from 'react-router-dom'

function renderPage() {
  return render(
    createElement(
      DumpBoundary,
      null,
      createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(SettingsPage)),
    ),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  setWebUiRuntime(false)
  setWebUiCapabilities([])
  api.settings.get = vi.fn(async () => ({}))
})

describe('SettingsPage — 远程教师能力', () => {
  it('无 host-admin 时提示只读，禁用设置输入且不挂载管理区', async () => {
    setWebUiRuntime(true)
    setWebUiCapabilities(['public-read', 'business-write'])
    renderPage()
    expect(await screen.findByText(/当前教师账号为只读访问/)).toBeTruthy()
    expect(document.querySelector('fieldset')?.disabled).toBe(true)
    expect(screen.queryByText('日志查看')).toBeNull()
    expect(screen.queryByText('数据与备份')).toBeNull()
    expect(screen.queryByRole('button', { name: /本机 WebUI/ })).toBeNull()
    expect(api.log.list).not.toHaveBeenCalled()
    expect(api.backup.listAuto).not.toHaveBeenCalled()
    expect(api.settings.reset).not.toHaveBeenCalled()
  })

  it('有 host-admin 的本地 Web 管理端保留全部管理区', async () => {
    setWebUiRuntime(true)
    setWebUiCapabilities(['public-read', 'business-write', 'host-admin'])
    renderPage()
    expect(await screen.findByText('日志查看')).toBeTruthy()
    expect(screen.getByText('数据与备份')).toBeTruthy()
    expect(screen.queryByText(/当前教师账号为只读访问/)).toBeNull()
    expect(document.querySelector('fieldset')?.disabled).toBe(false)
  })
})

describe('SettingsPage', () => {
  it('加载后渲染全部 Section 标题', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('通用')).toBeTruthy())
    expect(screen.getByText('对话')).toBeTruthy()
    expect(screen.getByText('连接中心')).toBeTruthy()
    expect(screen.getByText('MCP 集成')).toBeTruthy()
    expect(screen.getByText('数据与备份')).toBeTruthy()
    expect(screen.getByText('日志查看')).toBeTruthy()
    expect(screen.getByText('关于')).toBeTruthy()
    // 关于节默认展开(O3)，运行时版本来自主进程 IPC（异步），等渲染完成再断言
    await waitFor(() => expect(screen.getByText(/dsh 0\.2\.2-rc\.1/)).toBeTruthy())
    expect(screen.getByText(/dsh-im 5\.10\.0/)).toBeTruthy()
    expect(screen.getByText(/pi-ai 1\.4\.0/)).toBeTruthy()
    expect(screen.getByText(/Vite 8\.3/)).toBeTruthy()
    expect(screen.queryByText(/dsh 内置/)).toBeNull()
    expect(api.settings.get).toHaveBeenCalled()
    expect(screen.queryByText('Cloudflare 隧道')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /本机 WebUI/ }))
    expect(screen.getByText('访问令牌')).toBeTruthy()
    expect(screen.queryByText('Cloudflare 隧道')).toBeNull()
    // 阶段 2: 数据源集成并入连接中心(展开后可见,替代原「飞书集成」区)
    // 连接中心卡折叠时不启动 dsh-im 宿主;展开后直接嵌入面板,不再靠「打开 IM 插件」按钮转跳到侧栏弹窗
    expect(api.dshIm.open).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('连接中心'))
    // 宿主 open() 是异步的:卡片展开时面板先是「正在打开」,拿到结果后才挂 iframe。
    // 两者相差一次调度,慢调度器下会拉开——要断言的并进同一个 waitFor 里等。
    await waitFor(() => {
      expect(screen.getByText('数据源集成')).toBeTruthy()
      expect(screen.getByTitle('dsh-im').getAttribute('src')).toBe('/im/')
    })
    expect(screen.queryByRole('button', { name: '打开 IM 插件' })).toBeNull()
    expect(screen.getByTestId('dsh-im-viewport')).toBeTruthy()
    expect(api.dshIm.open).toHaveBeenCalledTimes(1)
    expect(screen.getByText('飞书多维表格同步')).toBeTruthy()
    expect(screen.getByText('App ID')).toBeTruthy()
    expect(screen.getByText('教师 open_id')).toBeTruthy()
    expect(screen.getByText('教师推送')).toBeTruthy()
  })

  it('出站 App ID 失焦后写入飞书凭证，不经过聊天插件', async () => {
    renderPage()
    fireEvent.click(await screen.findByText('连接中心'))
    const input = await screen.findByPlaceholderText('cli_')
    fireEvent.change(input, { target: { value: 'cli_a0b1c2d3e4f56789' } })
    fireEvent.blur(input)
    await waitFor(() =>
      expect(api.settings.set).toHaveBeenCalledWith('feishu.appId', 'cli_a0b1c2d3e4f56789'),
    )
  })

  it('加载中显示 loading 态(挂起期间)', async () => {
    api.settings.get = vi.fn(() => new Promise(() => {})) // 永不 resolve
    renderPage()
    expect(screen.getByText('加载中...')).toBeTruthy()
    expect(screen.queryByText('通用')).toBeNull()
  })

  it('settings.get 失败 → 错误态 + 重试按钮,重试成功恢复', async () => {
    api.settings.get = vi.fn(async () => {
      throw new Error('IPC 断开')
    })
    renderPage()
    await waitFor(() => expect(screen.getByText(/重试/)).toBeTruthy())
    // 重试成功
    api.settings.get = vi.fn(async () => ({}))
    fireEvent.click(screen.getByText(/重试/))
    await waitFor(() => expect(screen.getByText('通用')).toBeTruthy())
  })

  it('语言切换保存 general.language', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('通用')).toBeTruthy())
    const select = screen.getByLabelText(/切换界面语言/)
    fireEvent.change(select, { target: { value: 'en' } })
    await waitFor(() =>
      expect(api.settings.set).toHaveBeenCalledWith('general.language', 'en-US'),
    )
  })

  it('重置走确认弹窗,确认后调用 settings.reset', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('通用')).toBeTruthy())
    fireEvent.click(screen.getByLabelText('恢复默认'))
    // 确认弹窗出现 → 点确认
    const confirmBtn = await screen.findByRole('button', { name: '确认' })
    fireEvent.click(confirmBtn)
    await waitFor(() => expect(api.settings.reset).toHaveBeenCalled())
  })

  it('关于文案与 lock 里的运行时、目录、Vite 一致', () => {
    const zh = JSON.parse(readFileSync(resolve('src/renderer/i18n/zh.json'), 'utf8')) as Record<
      string,
      string
    >
    const en = JSON.parse(readFileSync(resolve('src/renderer/i18n/en.json'), 'utf8')) as Record<
      string,
      string
    >
    // dsh/dsh-im 版本改为运行时 IPC 注入，文案只留 {version} 占位；
    // 兜底版本仍须与 package.json 的 dsh pin 一致（防升级漂移）。
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    const dshPin = pkg.dependencies['@deepseek-ai/dsh-sdk-client']
    expect(zh['page.settings.about.core.dsh']).toBe('— Agent 运行时（dsh {version}）')
    expect(en['page.settings.about.core.dsh']).toBe('— Agent runtime (dsh {version})')
    expect(zh['page.settings.about.core.dshIm']).toBe('— 连接中心插件（dsh-im {version}）')
    expect(en['page.settings.about.core.dshIm']).toBe('— Connection center plugin (dsh-im {version})')
    // 兜底版本在 dsh-version 单一来源模块里，必须与 package.json 的 pin 一致
    const versionSource = readFileSync(
      resolve('src/main/services/dsh/dsh-version.ts'),
      'utf8',
    )
    expect(versionSource).toContain(`FALLBACK_VERSION = '${dshPin}'`)
    expect(zh['page.settings.about.core.piAi']).toBe('— 模型目录（pi-ai 1.4.0）')
    expect(en['page.settings.about.core.piAi']).toBe('— Model catalog (pi-ai 1.4.0)')
    expect(zh['page.settings.about.core.piAgent']).toBeUndefined()
    expect(en['page.settings.about.core.piAgent']).toBeUndefined()
  })

})

describe('SettingsPage — 「连接中心」卡标题栏的远程控制手机图标', () => {
  afterEach(() => {
    setWebUiCapabilities([])
  })

  it('桌面持有 native-device:手机图标在标题栏、折叠按钮外面;卡片没展开时不启动 dsh-im 宿主', async () => {
    setWebUiCapabilities(['public-read', 'business-write', 'host-admin', 'native-device'])
    renderPage()
    await screen.findByText('连接中心')
    const phone = screen.getByRole('button', { name: '远程控制' })
    const collapse = screen.getByRole('button', { name: /连接中心/ })
    expect(collapse.contains(phone)).toBe(false)
    expect(collapse.getAttribute('aria-expanded')).toBe('false')
    expect(api.dshIm.open).not.toHaveBeenCalled()
    // 点手机图标只开远程控制弹层,不展开卡片。
    fireEvent.click(phone)
    await screen.findByTestId('remote-access-panel')
    expect(collapse.getAttribute('aria-expanded')).toBe('false')
    expect(api.dshIm.open).not.toHaveBeenCalled()
  })

  it('局域网浏览器(没有 native-device):标题栏不放手机图标', async () => {
    setWebUiCapabilities(['public-read', 'business-write', 'host-admin'])
    renderPage()
    await screen.findByText('连接中心')
    expect(screen.queryByRole('button', { name: '远程控制' })).toBeNull()
  })
})
