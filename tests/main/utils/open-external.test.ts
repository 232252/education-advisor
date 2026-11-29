// =============================================================
// openExternalUrl 白名单测试 — https/mailto 放行,其余协议与非法 URL 拒绝
//
// batch247:两个入口都返回「有没有真的打开」。以前返回 void,调用方无从知道被白名单拒了——
// WebUI 选 HTTP 协议时「在浏览器打开」点了没反应,却报成功。
// 新增 openAppUrl:只给应用自己拼出来的本地地址用(WebUI 访问地址),http 也放行。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openAppUrl, openExternalUrl } from '../../../src/main/utils/open-external'

const mocks = vi.hoisted(() => ({ openExternal: vi.fn(async () => {}) }))

vi.mock('electron', () => ({
  shell: { openExternal: mocks.openExternal },
  app: { getPath: vi.fn(() => '/tmp/ea-open-external-test') },
}))

describe('openExternalUrl — 渲染层给的外链', () => {
  beforeEach(() => mocks.openExternal.mockClear())

  it('放行 https 链接,返回 true', async () => {
    await expect(openExternalUrl('https://github.com/x/y/releases/tag/v1')).resolves.toBe(true)
    expect(mocks.openExternal).toHaveBeenCalledWith('https://github.com/x/y/releases/tag/v1')
  })

  it('放行 mailto 链接', async () => {
    await expect(openExternalUrl('mailto:support@example.com')).resolves.toBe(true)
    expect(mocks.openExternal).toHaveBeenCalledWith('mailto:support@example.com')
  })

  it.each([
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'smb://host/share',
    'data:text/html,<script>x</script>',
    'http://insecure.example.com/path',
  ])('拒绝白名单外协议 %s', async (url) => {
    await expect(openExternalUrl(url)).resolves.toBe(false)
    expect(mocks.openExternal).not.toHaveBeenCalled()
  })

  it('非法 URL 不抛错、不打开,返回 false(调用点无需包 try)', async () => {
    await expect(openExternalUrl('not a url at all')).resolves.toBe(false)
    expect(mocks.openExternal).not.toHaveBeenCalled()
  })

  it('系统打开失败时返回 false,不抛(调用方都是 void 调用,抛出去就是没人处理的拒绝)', async () => {
    mocks.openExternal.mockRejectedValueOnce(new Error('no handler'))
    await expect(openExternalUrl('https://example.com')).resolves.toBe(false)
  })
})

describe('openAppUrl — 应用自己拼的本地地址(主进程按监听地址拼出来,不是渲染层给的 href)', () => {
  beforeEach(() => mocks.openExternal.mockClear())

  it('http 也开:127.0.0.1 / 局域网 IP / [::1] / localhost', async () => {
    for (const url of [
      'http://127.0.0.1:18765/?k=abc',
      'http://192.168.1.5:18765/?k=abc',
      'http://[::1]:18765/',
      'https://localhost:18765/?k=abc',
    ]) {
      await expect(openAppUrl(url)).resolves.toBe(true)
    }
    expect(mocks.openExternal).toHaveBeenCalledTimes(4)
  })

  it.each([
    ['域名主机', 'http://example.com/'],
    ['伪装成 IP 前缀的域名', 'http://127.0.0.1.evil.com/'],
    ['带用户名密码', 'http://user:pw@127.0.0.1:18765/'],
    ['别的协议', 'ftp://127.0.0.1/'],
    ['file', 'file:///C:/x'],
    ['javascript', 'javascript:alert(1)'],
    ['非法 URL', 'not a url'],
  ])('只认 IP 字面量或 localhost 的 http / https,且不带用户名密码:%s 不开', async (_label, url) => {
    await expect(openAppUrl(url)).resolves.toBe(false)
    expect(mocks.openExternal).not.toHaveBeenCalled()
  })

  it('系统打开失败时返回 false,不抛', async () => {
    mocks.openExternal.mockRejectedValueOnce(new Error('no handler'))
    await expect(openAppUrl('http://127.0.0.1:18765/')).resolves.toBe(false)
  })
})
