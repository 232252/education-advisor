// =============================================================
// batch 219 — 假的 process.resourcesPath 助手:import 之前钉好、文件跑完还原
// =============================================================

import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

// 与真实用法一致:hoisted 块早于所有 import 执行 —— 这一行能跑通,本身就说明助手在 import 之前可用
const pinned = await vi.hoisted(
  async () => (await import('./helpers/fake-resources')).pinFakeResourcesPath(),
)
// 这个模块在被 import 的那一刻读 process.resourcesPath:它读到的必须是钉好的值
import { resourcesPathAtImport } from './helpers/fixtures/reads-resources-at-import'

it('钉上的目录在本文件专属的临时根之下,import 之前就已经生效', () => {
  expect(pinned).toBe(join(fileTmpDir(), 'fake-resources'))
  expect(process.resourcesPath).toBe(pinned)
  expect(dirname(dirname(pinned))).toBe(tmpdir())
  expect(resourcesPathAtImport).toBe(pinned)
})

it('同一个文件里再钉一次:目录不变,不多登记收尾钩子', async () => {
  const { pinFakeResourcesPath } = await import('./helpers/fake-resources')
  const registered: Array<() => void> = []
  expect(pinFakeResourcesPath((hook) => registered.push(hook))).toBe(pinned)
  expect(process.resourcesPath).toBe(pinned)
  expect(registered).toEqual([])
})

it('登记的收尾钩子把 resourcesPath 还原成钉之前的值', async () => {
  const { pinFakeResourcesPath, restoreResourcesPath } = await import('./helpers/fake-resources')
  Object.defineProperty(process, 'resourcesPath', { value: '/earlier/file-left-it', configurable: true })
  const registered: Array<() => void> = []
  pinFakeResourcesPath((hook) => registered.push(hook))
  expect(process.resourcesPath).toBe(pinned)
  expect(registered).toHaveLength(1)
  registered[0]()
  expect(process.resourcesPath).toBe('/earlier/file-left-it')
  // 进来之前没有这个属性(Node 里本来就没有):还原成「没有」,而不是留一个 undefined
  restoreResourcesPath(undefined)
  expect('resourcesPath' in process).toBe(false)
})
