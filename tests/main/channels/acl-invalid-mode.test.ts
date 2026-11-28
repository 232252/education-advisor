// =============================================================
// batch 202 — 渠道访问控制(ACL)模式:非法值静默变成「开放」+ 表单是自由文本
//
// 缺陷形态(合并自 feat/connection-center-more-channels):
//   policyFromConfig 对 aclDm/aclGroup 只认 'open'|'allowlist'|'deny' 三个字面量,
//   其余一律回落默认值 —— 而默认是 open。manifest 里这两个字段又是自由文本框,
//   教师手输 "AllowList"(大小写不同)、"白名单"、"allow list" 都会被静默当成
//   **不限制**:教师以为设了白名单,实际谁都能跟机器人聊、花教师的额度。
//   访问控制的配置错误必须 fail-closed,不能 fail-open。
//
// 契约:
//   1) 合法值大小写/首尾空白不敏感;
//   2) 空值 / 未配置 → 默认(open),行为不变;
//   3) 非法值 → 按 deny 处理,并经 onInvalid 上报(渠道侧记一条告警);
//   4) manifest 里 ACL 模式字段是下拉选择,选项恰为 open / allowlist / deny。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

import { checkAcl, policyFromConfig } from '../../../src/main/services/channels/adapters/_shared/acl'
import { feishuManifest } from '../../../src/main/services/channels/adapters/feishu/manifest'
import { qqManifest } from '../../../src/main/services/channels/adapters/qq/manifest'
import { weixinManifest } from '../../../src/main/services/channels/adapters/weixin/manifest'
import { xiaoyiManifest } from '../../../src/main/services/channels/adapters/xiaoyi/manifest'
import { yuanbaoManifest } from '../../../src/main/services/channels/adapters/yuanbao/manifest'

const MODES = ['allowlist', 'deny', 'open']

describe('policyFromConfig — 模式解析', () => {
  it('合法值大小写 / 首尾空白不敏感', () => {
    expect(policyFromConfig({ aclDm: ' AllowList ' }).dm).toBe('allowlist')
    expect(policyFromConfig({ aclDm: 'DENY' }).dm).toBe('deny')
    expect(policyFromConfig({ aclGroup: 'Open' }).group).toBe('open')
    // 旧字段名(dmPolicy / groupPolicy)仍兼容
    expect(policyFromConfig({ dmPolicy: 'allowlist' }).dm).toBe('allowlist')
    expect(policyFromConfig({ groupPolicy: 'deny' }).group).toBe('deny')
  })

  it('空值 / 未配置 → 默认 open(行为不变,回归锚)', () => {
    expect(policyFromConfig({}).dm).toBe('open')
    expect(policyFromConfig({}).group).toBe('open')
    expect(policyFromConfig({ aclDm: '', aclGroup: '   ' }).dm).toBe('open')
    expect(policyFromConfig({ aclDm: undefined, aclGroup: null }).group).toBe('open')
  })

  it('非法值 fail-closed: 按 deny 处理并上报(原实现静默当成 open)', () => {
    const onInvalid = vi.fn()
    const bad = ['白名单', 'whitelist', 'allow list', 'off', 'on', 'open2', 0, false, true, {}, []]
    for (const value of bad) {
      const policy = policyFromConfig({ aclDm: value, aclGroup: value }, { onInvalid })
      expect(policy.dm, `aclDm=${String(value)}`).toBe('deny')
      expect(policy.group, `aclGroup=${String(value)}`).toBe('deny')
    }
    expect(onInvalid).toHaveBeenCalledTimes(bad.length * 2)
    expect(onInvalid.mock.calls[0]?.[0]).toBe('aclDm')
  })

  it('非法值的实际效果: 谁都被拒(而不是谁都能聊)', () => {
    const policy = policyFromConfig({ aclDm: '白名单', allowFrom: 'ou_teacher' })
    expect(checkAcl(policy, { chatType: 'p2p', senderId: 'ou_teacher' }).decision).toBe('deny')
    expect(checkAcl(policy, { chatType: 'p2p', senderId: 'ou_stranger' }).decision).toBe('deny')
  })

  it('合法值配置时不触发 onInvalid', () => {
    const onInvalid = vi.fn()
    policyFromConfig({ aclDm: 'allowlist', aclGroup: 'Deny ' }, { onInvalid })
    expect(onInvalid).not.toHaveBeenCalled()
  })
})

describe('manifest — ACL 模式字段是下拉选择(从源头挡住拼写错误)', () => {
  const manifests = {
    feishu: feishuManifest,
    weixin: weixinManifest,
    qq: qqManifest,
    yuanbao: yuanbaoManifest,
    xiaoyi: xiaoyiManifest,
  }

  it.each(Object.entries(manifests))(
    '%s: aclDm(/aclGroup) 为 select,选项恰为 open / allowlist / deny,默认 open',
    (_name, manifest) => {
      const fields = manifest.configSchema.filter(
        (f) => f.name === 'aclDm' || f.name === 'aclGroup',
      )
      expect(fields.length, '至少声明 aclDm').toBeGreaterThanOrEqual(1)
      for (const f of fields) {
        expect(f.type, f.name).toBe('select')
        expect([...(f.options ?? [])].map((o) => o.value).sort(), f.name).toEqual(MODES)
        expect(f.default, f.name).toBe('open')
      }
    },
  )
})
