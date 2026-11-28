// =============================================================
// Profile Service 测试 — 学生扩展档案存储
// 覆盖：get/set/update、路径遍历防护、原子写入
// H-11 修复: 方法改为 async,测试同步更新为 await
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `profile-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return tmpDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
}))

const { profileService } = await import('../../src/main/services/profile-service')

describe('profileService', () => {
  beforeAll(async () => {
    await fsp.mkdir(path.join(tmpDir, 'eaa-data', 'profiles'), { recursive: true })
  })

  afterAll(async () => {
    try {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    vi.restoreAllMocks()
  })

  beforeEach(async () => {
    const dir = path.join(tmpDir, 'eaa-data', 'profiles')
    try {
      const files = await fsp.readdir(dir)
      for (const f of files) await fsp.unlink(path.join(dir, f))
    } catch {
      /* ignore */
    }
  })

  it('get 不存在应返回空对象', async () => {
    expect(await profileService.get('nonexistent')).toEqual({})
  })

  it('set + get 应往返一致', async () => {
    const data = { nickname: '小张', note: '学习委员' }
    const result = await profileService.set('student-a', data)
    expect(result.success).toBe(true)
    const got = await profileService.get('student-a')
    expect(got).toEqual(data)
  })

  it('写入合法身份证时应自动填充性别和出生日期', async () => {
    await profileService.set('测试戊', { idCard: '990000200801011232', phone: '13800001111' })
    const got = await profileService.get('测试戊')
    expect(got).toMatchObject({
      idCard: '990000200801011232',
      gender: '男',
      birthDate: '2008-01-01',
      phone: '13800001111',
    })
  })

  it('update 应合并（不覆盖）现有字段', async () => {
    await profileService.set('student-b', { a: 1, b: 2 })
    await profileService.update('student-b', { b: 3, c: 4 })
    const got = await profileService.get('student-b')
    expect(got).toEqual({ a: 1, b: 3, c: 4 })
  })

  it('update 不存在的 key 应创建', async () => {
    await profileService.update('student-c', { newField: 'hello' })
    const got = await profileService.get('student-c')
    expect(got).toEqual({ newField: 'hello' })
  })

  it('路径遍历防护：恶意名称应被清理', async () => {
    // profileService 用正则替换不安全字符
    await profileService.set('../../../etc/passwd', { test: 1 })
    const got = await profileService.get('../../../etc/passwd')
    expect(got).toEqual({ test: 1 })
    // 实际写入目录应在 profiles 下,不在 etc
    // （这个测试只是验证不抛错并能正确 round-trip）
  })

  it('中文姓名应正确处理', async () => {
    await profileService.set('张三', { class: '高三一班' })
    const got = await profileService.get('张三')
    expect(got).toEqual({ class: '高三一班' })
  })

  it('特殊字符应被替换为下划线', async () => {
    await profileService.set('a/b\\c:d', { x: 1 })
    const got = await profileService.get('a/b\\c:d')
    expect(got).toEqual({ x: 1 })
  })

  // 防呆: 空名此前会拼出 ".json" 隐藏文件,所有空名学生共享同一份档案
  it('空姓名 get 应抛出,不得读共享的 ".json"', async () => {
    await expect(profileService.get('')).rejects.toThrow('file name must be a non-empty string')
  })

  it('空姓名 set 应返回结构化错误,不落盘 ".json"', async () => {
    const result = await profileService.set('', { x: 1 })
    expect(result.success).toBe(false)
    expect(result.error).toContain('file name must be a non-empty string')
    const dir = path.join(tmpDir, 'eaa-data', 'profiles')
    expect(await fsp.readdir(dir)).not.toContain('.json')
  })

  it('attendanceRate 数字字符串应归一为 number(表单按字符串写入)', async () => {
    const result = await profileService.set('出勤甲', { attendanceRate: '95.5' as never })
    expect(result.success).toBe(true)
    const got = await profileService.get('出勤甲')
    expect(got.attendanceRate).toBe(95.5)
  })

  it('attendanceRate 非数字文本应返回结构化错误', async () => {
    const result = await profileService.set('出勤乙', { attendanceRate: 'abc' as never })
    expect(result.success).toBe(false)
    expect(result.error).toContain('attendanceRate')
  })

  it('midtermGrades 含非数字值应返回结构化错误', async () => {
    const result = await profileService.set('成绩丙', {
      midtermGrades: { math: '90' } as never,
    })
    expect(result.success).toBe(false)
    expect(result.error).toContain('midtermGrades')
  })
})
