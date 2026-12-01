import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clientIdCookie,
  createPrefixCache,
  expandIpv6,
  generateAccessToken,
  isLoopbackAddress,
  isPrivateOrLoopbackAddress,
  isUsableAccessToken,
  ipv6Prefix64,
  listenHost,
  remoteAllowed,
  sessionCookie,
  tokenBits,
  tokensMatch,
} from '../../src/main/services/webui/security'

describe('webui security', () => {
  it('生成 256-bit 令牌且定长比较', () => {
    const token = generateAccessToken()
    expect(isUsableAccessToken(token)).toBe(true)
    expect(tokenBits(token)).toBe(256)
    expect(tokensMatch(token, token)).toBe(true)
    expect(tokensMatch(token, `${token}x`)).toBe(false)
    expect(tokensMatch('', token)).toBe(false)
  })

  it('内部 Host 与远程 WebUI 使用不同 Cookie 名称', () => {
    expect(sessionCookie('internal', false, 'ea_internal_k')).toContain('ea_internal_k=internal')
    expect(sessionCookie('remote', false)).toContain('ea_k=remote')
    expect(clientIdCookie('client-a', 'secret', 'ea_internal_cid')).toContain('ea_internal_cid=')
    expect(clientIdCookie('client-a', 'secret')).toContain('ea_cid=')
  })

  it('私网 / 回环判定', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isPrivateOrLoopbackAddress('192.168.1.8')).toBe(true)
    expect(isPrivateOrLoopbackAddress('10.0.0.2')).toBe(true)
    expect(isPrivateOrLoopbackAddress('172.16.0.1')).toBe(true)
    expect(isPrivateOrLoopbackAddress('100.64.0.1')).toBe(true)
    expect(isPrivateOrLoopbackAddress('8.8.8.8')).toBe(false)
    expect(isPrivateOrLoopbackAddress('fd12:3456:789a::1')).toBe(true)
    expect(isPrivateOrLoopbackAddress('fe80::1')).toBe(true)
    expect(isPrivateOrLoopbackAddress('2001:4860:4860::8888')).toBe(false)
  })

  it('IPv6 /64 前缀展开', () => {
    expect(expandIpv6('2001:db8:1:2::3')).toBe('2001:0db8:0001:0002:0000:0000:0000:0003')
    expect(ipv6Prefix64('2001:db8:1:2::3')).toBe('2001:0db8:0001:0002')
  })

  it('lan 绑定拒绝公网，放行同 /64', () => {
    const prefixes = ['2001:0db8:0001:0002']
    expect(remoteAllowed('8.8.8.8', 'lan', prefixes)).toBe(false)
    expect(remoteAllowed('192.168.1.20', 'lan', prefixes)).toBe(true)
    expect(remoteAllowed('2001:db8:1:2::9', 'lan', prefixes)).toBe(true)
    expect(remoteAllowed('2001:db8:ffff::1', 'lan', prefixes)).toBe(false)
    expect(remoteAllowed('8.8.8.8', 'all', prefixes)).toBe(true)
    expect(remoteAllowed('192.168.1.20', 'loopback', prefixes)).toBe(false)
    expect(remoteAllowed('127.0.0.1', 'loopback', prefixes)).toBe(true)
  })

  it('listenHost 随绑定与 IPv6 变化', () => {
    expect(listenHost('loopback', false)).toBe('127.0.0.1')
    expect(listenHost('loopback', true)).toBe('127.0.0.1 / ::1')
    expect(listenHost('lan', true)).toBe('::')
    expect(listenHost('lan', false)).toBe('0.0.0.0')
  })
})

// batch252:IPv6 允许段以前在网关启动时算一次就不变了——教师带着笔记本换教室 / 换 Wi-Fi 之后,
// 界面上列出的新 IPv6 地址网关自己不认(source denied),要等网关重启。按时间窗重算。
describe('createPrefixCache — IPv6 允许段按时间窗刷新', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('窗口内只算一次、结果不变;过了窗口用新算的', () => {
    let calls = 0
    let current = ['2001:0db8:0001:0002']
    const cache = createPrefixCache(10_000, () => {
      calls += 1
      return current
    })
    expect(cache()).toEqual(['2001:0db8:0001:0002'])
    expect(cache()).toEqual(['2001:0db8:0001:0002'])
    expect(calls).toBe(1)

    current = ['2001:0db8:000a:000b']
    expect(cache()).toEqual(['2001:0db8:0001:0002'])
    vi.setSystemTime(Date.now() + 10_001)
    expect(cache()).toEqual(['2001:0db8:000a:000b'])
    expect(calls).toBe(2)
  })

  it('默认按本机网卡算', () => {
    expect(() => createPrefixCache(1000)()).not.toThrow()
  })
})
