// =============================================================
// batch 83 — class-service.create 须字段类型校验(与 update 对齐)
// create params.grade?.trim() 对数字抛裸 TypeError("trim is not a function")
// 被 catch 成不可诊断错误文案;update 已加 string|null 守卫,create 漏网。
// 契约: grade/note/teacher 非 string|null 时返回可诊断结构化错误。
// =============================================================

import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const tmpDir = `${tmpBase}${sep}class-create-guard-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    userDataDir: tmpDir,
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return tmpDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))

import { classService } from '../../src/main/services/class-service'
import { dbService } from '../../src/main/services/db-service'

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
  await dbService.init()
})
afterAll(async () => {
  await dbService.close()
  await fsp.rm(mocks.userDataDir, { recursive: true, force: true }).catch(() => {})
})

describe('classService.create — 字段类型守卫', () => {
  it('grade 传数字: 返回可诊断错误(非裸 TypeError)', () => {
    const r = classService.create({ class_id: 'G7-9', name: '测试班', grade: 123 as never })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/grade.*string/)
  })

  it('note 传数字: 返回可诊断错误', () => {
    const r = classService.create({ class_id: 'G7-10', name: '测试班', note: 456 as never })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/note.*string/)
  })

  it('合法字符串字段正常创建(回归锚)', () => {
    if (!dbService.isReady()) return
    const r = classService.create({ class_id: 'G7-11', name: '测试班', grade: '七年级' })
    expect(r.success).toBe(true)
  })
})