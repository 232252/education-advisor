import { describe, expect, it } from 'vitest'
import {
  allowsInsecureRemoteRelay,
  normalizeRemoteRelayUrl,
  validateRemoteRelayUrl,
} from '../../src/main/services/remote-access/relay-url'

describe('remote relay URL validation', () => {
  it('只接受无凭据/查询/片段的 HTTPS URL，并去掉尾部斜线', () => {
    expect(normalizeRemoteRelayUrl(' https://relay.example/ ')).toEqual({
      url: 'https://relay.example',
      origin: 'https://relay.example',
    })
    for (const value of [
      'http://relay.example',
      'file:///tmp/relay',
      'https://user:pass@relay.example',
      'https://relay.example/?token=x',
      'https://relay.example/#fragment',
      'not a url',
      '',
    ]) {
      expect(validateRemoteRelayUrl(value)).not.toBeNull()
    }
  })

  it('HTTP 仅在本地开发显式 env 开启时允许', () => {
    expect(allowsInsecureRemoteRelay({ EA_REMOTE_ALLOW_INSECURE_RELAY: '1' }, false)).toBe(true)
    expect(allowsInsecureRemoteRelay({ EA_REMOTE_ALLOW_INSECURE_RELAY: '1' }, true)).toBe(false)
    expect(allowsInsecureRemoteRelay({}, false)).toBe(false)
    expect(normalizeRemoteRelayUrl('http://127.0.0.1:8080', { allowInsecureHttp: true })?.origin).toBe(
      'http://127.0.0.1:8080',
    )
  })
})
