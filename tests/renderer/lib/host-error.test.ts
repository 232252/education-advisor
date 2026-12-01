import { describe, expect, it } from 'vitest'
import { hostErrorText } from '../../../src/renderer/lib/host-error'

describe('hostErrorText', () => {
  it('保留 WebUI ACL 的结构化拒绝原因', () => {
    const err = Object.assign(new Error('denied'), {
      code: 'CAPABILITY_DENIED',
      capability: 'host-admin',
      recoverAction: 'login-with-required-role',
    })
    const text = hostErrorText(err, '保存失败')
    expect(text).toContain('CAPABILITY_DENIED')
    expect(text).toContain('host-admin')
    expect(text).toContain('login-with-required-role')
    expect(text).toContain('denied')
  })

  it('普通桌面错误保持原有通用提示', () => {
    expect(hostErrorText(new Error('disk full'), '保存失败')).toBe('保存失败')
  })
})
