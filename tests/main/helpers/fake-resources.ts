// =============================================================
// 假的 process.resourcesPath —— 源码(AgentService 等)在 import 期就读它来定配置目录,
// 测试必须在 import 源码之前钉好,文件跑完还原。
//
// 背景(batch219):二十来个测试文件各写一遍
//   if (!process.resourcesPath) {
//     Object.defineProperty(process, 'resourcesPath', { value: join(tmpdir(), 'fake-resources'), configurable: true })
//   }
// 三处毛病:路径在公共位置(<系统临时目录>/fake-resources —— 跨文件、跨次运行共用,谁往里写了
// 别人都看得到);钉上不还原 —— 同一个 worker 里 process 对象共用,后面的文件接着用;
// 「没设才设」意味着前面文件漏下来的值被默默沿用,文件的行为取决于同 worker 里排在前面的是谁。
//
// 用法:vi.hoisted 早于 import 执行,助手只能在 hoisted 块里动态 import —— 写成 await vi.hoisted(async …),
// vitest 会等它落定再执行 import:
//   const fakeResources = await vi.hoisted(
//     async () => (await import('./helpers/fake-resources')).pinFakeResourcesPath(),
//   )
// 返回钉上的目录(本文件专属,文件跑完连同下面的东西一起删);要往里放文件的测试用它拼路径。
// =============================================================

import { join } from 'node:path'
import { afterAll } from 'vitest'
import { fileTmpDir } from './temp-dir'

type ProcessWithResources = { resourcesPath?: string }

/** 把 process.resourcesPath 设回 previous;进来之前没有这个属性就还原成「没有」。 */
export function restoreResourcesPath(previous: string | undefined): void {
  if (previous === undefined) {
    delete (process as ProcessWithResources).resourcesPath
    return
  }
  Object.defineProperty(process, 'resourcesPath', { value: previous, configurable: true })
}

/** 登记收尾钩子的方式;默认交给 vitest 的 afterAll(测试可以换成自己的,好手动触发) */
export type RegisterCleanup = (hook: () => void) => void

/**
 * 把 process.resourcesPath 钉到本文件专属的假目录,文件跑完还原成进来之前的值。
 * 只能在收集阶段(模块顶层 / vi.hoisted 块里)调用:收尾钩子要在那时登记才生效。
 * 同一个文件里重复调用是幂等的。
 */
export function pinFakeResourcesPath(register: RegisterCleanup = afterAll): string {
  const dir = join(fileTmpDir(), 'fake-resources')
  const previous = process.resourcesPath
  if (previous === dir) return dir
  Object.defineProperty(process, 'resourcesPath', { value: dir, configurable: true })
  register(() => restoreResourcesPath(previous))
  return dir
}
