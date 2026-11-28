// =============================================================
// batch 101 — setCustomModels 危险键绕过原型污染
// update 路径有 validation 危险键守卫,但 setCustomModels 绕过
// dotPath 校验直写 customModels[providerId]: '__proto__' 替换
// 对象原型,'constructor'/'prototype' 破坏结构 → 设置序列化/深拷贝
// 损坏,此后所有设置读写异常。
// 契约: 危险键拒绝抛错;正常 providerId 照常。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `settings-proto-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir },
}))

const { settingsService } = await import('../../src/main/services/settings-service')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  settingsService.reset()
})
afterAll(async () => {
  settingsService.reset()
  // update / reset 都是节流写盘,定时器挂在服务上:不落定就删目录,它会在文件跑完之后把目录建回来
  await settingsService.flush()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('setCustomModels — 危险键拒绝', () => {
  it.each(['__proto__', 'constructor', 'prototype'])('providerId=%s 拒绝', (key) => {
    expect(() => settingsService.setCustomModels(key, [{ id: 'm1' }])).toThrow()
    const custom = settingsService.getSettings().models.customModels ?? {}
    expect(Object.getPrototypeOf(custom)).toBe(Object.prototype)
  })

  it('空串 providerId 拒绝', () => {
    expect(() => settingsService.setCustomModels('', [{ id: 'm1' }])).toThrow()
  })

  it('正常 providerId 照常(回归锚)', () => {
    expect(() => settingsService.setCustomModels('openai', [{ id: 'gpt-x' }])).not.toThrow()
    const custom = settingsService.getSettings().models.customModels ?? {}
    expect(custom.openai).toBeTruthy()
  })
})
