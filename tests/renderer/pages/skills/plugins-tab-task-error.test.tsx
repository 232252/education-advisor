// =============================================================
// batch 46 — PluginsTab 批改任务数加载失败不得成未处理拒绝
// 挂载 effect 的 async IIFE 裸 await grading.listTasks(),
// IPC reject 时无 catch → unhandled rejection。
// 契约: 失败静默降级(计数保持 null 显示 —),页面正常渲染。
// =============================================================

import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listTasks: vi.fn(),
  unhandled: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    settings: { get: async () => ({ mcp: { enabled: false } }) },
    mcp: { list: async () => ({ success: true, servers: [] }) },
    skill: { list: async () => [] },
    cron: { list: async () => [] },
    channels: { list: async () => [] },
    ollama: { detect: async () => ({ running: false, models: [] }) },
    grading: { listTasks: mocks.listTasks },
    dshIm: {
      pluginInstall: async () => ({ im: true, roster: true, grades: true, grading: true, conduct: true, lab: true }),
    },
    officeKit: {
      status: async () => ({ state: 'ready', source: 'bundled' }),
      install: async () => ({ state: 'ready', source: 'downloaded' }),
    },
  }),
}))

import { PluginsTab } from '../../../../src/renderer/pages/Skills/tabs/PluginsTab'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PluginsTab — 任务数加载失败降级', () => {
  it('listTasks reject 时页面正常渲染且不产生未处理拒绝', async () => {
    // jsdom 的 window unhandledrejection 不接 Node 进程级拒绝,
    // 用 process 监听才能真实捕获 async IIFE 的裸 await 拒绝
    const onUnhandled = (reason: unknown) => mocks.unhandled(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      mocks.listTasks.mockRejectedValue(new Error('grading offline'))
      render(
        <MemoryRouter>
          <PluginsTab />
        </MemoryRouter>,
      )
      expect(await screen.findByText('聊天连接')).toBeTruthy()
      // 给微任务与拒绝上报充分排空机会
      await new Promise((r) => setTimeout(r, 50))
      expect(mocks.unhandled).not.toHaveBeenCalled()
    } finally {
      process.removeListener('unhandledRejection', onUnhandled)
    }
  })
})