// =============================================================
// batch 30 — 档案损坏时 update 不得静默覆写丢字段
// update 经 get→readJsonOr 把损坏 JSON 当 {},合并 patch 后全量覆写
// → 除补丁外全部字段静默丢失。契约: 文件存在但损坏时 update 拒绝
// (返回 success:false),不覆写;文件不存在(新学生)仍允许创建。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `profile-corrupt-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return tmpDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
// 精确控制档案目录(避开 dev .app-data / prod userData 分叉)
vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => ({ profilesDir: path.join(tmpDir, 'profiles') }),
}))

const { profileService } = await import('../../src/main/services/profile-service')

const profilesDir = () => path.join(tmpDir, 'profiles')

describe('profileService.update — 损坏档案保护', () => {
  beforeAll(async () => {
    await fsp.mkdir(profilesDir(), { recursive: true })
  })
  afterAll(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    vi.restoreAllMocks()
  })
  beforeEach(async () => {
    for (const f of await fsp.readdir(profilesDir()).catch(() => [])) {
      await fsp.unlink(path.join(profilesDir(), f))
    }
  })

  it('档案文件损坏 → update 拒绝,不覆写丢字段', async () => {
    const file = path.join(profilesDir(), '张三.json')
    await fsp.writeFile(file, '{这不是合法 JSON', 'utf-8')
    const r = await profileService.update('张三', { parentName: '李四' })
    expect(r.success).toBe(false)
    // 原损坏内容仍在(未被空对象+补丁覆写)
    const raw = await fsp.readFile(file, 'utf-8')
    expect(raw).toBe('{这不是合法 JSON')
  })

  it('档案不存在(新学生) → update 仍允许创建', async () => {
    const r = await profileService.update('新生', { parentName: '王五' })
    expect(r.success).toBe(true)
    const got = await profileService.get('新生')
    expect(got.parentName).toBe('王五')
  })

  it('正常档案 → update 合并保留旧字段(不回归)', async () => {
    await profileService.set('赵六', { parentName: '旧家长', phone: '13800000000' } as never)
    const r = await profileService.update('赵六', { parentName: '新家长' })
    expect(r.success).toBe(true)
    const got = await profileService.get('赵六')
    expect(got.parentName).toBe('新家长')
    expect((got as { phone?: string }).phone).toBe('13800000000')
  })
})