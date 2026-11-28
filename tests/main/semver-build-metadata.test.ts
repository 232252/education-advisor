// =============================================================
// batch 109 — compareSemver 不识别 build 元数据
// '1.2.4+build'.split('.').map(Number) 末段 NaN,NaN 比较恒 false
// → 判等,真实新版被吞(hasUpdate=false 漏报更新);
// '1.0.0-beta.1+exp' 的 pre-release 尾段也混入 +meta。
// 契约: semver 规范 build 元数据不参与优先级比较,先剥 '+' 段。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// mock electron: update-service → logger/settings 顶层读 app.getPath('userData')
vi.mock('electron', () => ({
  app: {
    getPath: () => path.join(fileTmpDir(), 'semver-build-meta-test'),
    isPackaged: false,
    getVersion: () => '0.0.0',
  },
}))

import { compareSemver } from '../../src/main/services/update-service'

describe('compareSemver — build 元数据', () => {
  it('patch 更高但带 +meta → 仍判更新(缺陷形态: NaN 判等)', () => {
    expect(compareSemver('1.2.4+build.5', '1.2.3')).toBe(1)
    expect(compareSemver('1.2.3', '1.2.4+build.5')).toBe(-1)
  })

  it('build 元数据不参与比较: 同版本不同 meta 判等', () => {
    expect(compareSemver('1.2.3+build.1', '1.2.3+build.2')).toBe(0)
    expect(compareSemver('1.2.3+build', '1.2.3')).toBe(0)
    expect(compareSemver('v1.2.3+build', '1.2.3')).toBe(0)
  })

  it('pre-release 带 +meta: 剥离后正常比较', () => {
    expect(compareSemver('1.0.0-beta.2+exp', '1.0.0-beta.1')).toBe(1)
    expect(compareSemver('1.0.0+build', '1.0.0-beta.1')).toBe(1)
    expect(compareSemver('1.0.0-beta.1+exp', '1.0.0-beta.1')).toBe(0)
  })

  it('纯净版本号行为不变(回归锚)', () => {
    expect(compareSemver('2.0.0', '1.0.0')).toBe(1)
    expect(compareSemver('1.0.0', '1.0.0-beta')).toBe(1)
    expect(compareSemver('1.0.0-beta.1', '1.0.0-beta')).toBe(1)
    expect(compareSemver('1.0', '1.0.0')).toBe(0)
  })
})
