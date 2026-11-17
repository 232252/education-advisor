// =============================================================
// batch 87 — profileService.update 并发丢更新
// 缺陷: update 先异步 get 再 set,无 per-name 锁。两个并发 update
// 均读到旧档,后写者覆盖先写者补丁 → 字段静默丢失。
// 契约: 同一学生的并发 update 串行化,补丁字段全部保留。
// =============================================================

import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}profile-lock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { profileService } from '../../src/main/services/profile-service'

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true })
})

describe('profileService.update — 并发串行化', () => {
  it('两个并发 update 的补丁字段必须共存', async () => {
    const [r1, r2] = await Promise.all([
      profileService.update('并发甲', { phone: '13500000000' }),
      profileService.update('并发甲', { address: '测试地址一号' }),
    ])
    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    const data = await profileService.get('并发甲')
    expect(data.phone).toBe('13500000000')
    expect(data.address).toBe('测试地址一号')
  })

  it('三路并发 update 不丢任何字段', async () => {
    const results = await Promise.all([
      profileService.update('并发乙', { parentName: '家长甲' }),
      profileService.update('并发乙', { parentPhone: '13500000001' }),
      profileService.update('并发乙', { comments: '并发备注' }),
    ])
    expect(results.every((r) => r.success)).toBe(true)
    const data = await profileService.get('并发乙')
    expect(data.parentName).toBe('家长甲')
    expect(data.parentPhone).toBe('13500000001')
    expect(data.comments).toBe('并发备注')
  })

  it('不同学生并发 update 互不影响', async () => {
    await Promise.all([
      profileService.update('并发丙', { comments: '丙档案' }),
      profileService.update('并发丁', { comments: '丁档案' }),
    ])
    expect((await profileService.get('并发丙')).comments).toBe('丙档案')
    expect((await profileService.get('并发丁')).comments).toBe('丁档案')
  })
})
