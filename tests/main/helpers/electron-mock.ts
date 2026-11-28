// =============================================================
// 测试里替换 electron 的 app.getPath:所有路径都落在助手建的私有 userData 下,整个文件跑完再删。
//
// 用法(工厂必须写成 async + 动态 import:getPath 在 import 阶段就会被 utils/log/rotation 调到,
// 静态 import 进来的绑定那时还没初始化 —— batch211 踩过):
//   vi.mock('electron', async () => (await import('./helpers/electron-mock')).electronMock())
//
// 背景(batch216):此前 36 个测试文件写的是 `getPath: () => os.tmpdir()` —— userData 就是系统
// 临时目录的根,被测代码写出的 settings.json / logs / profiles 落在所有人的临时目录里,
// 没人清理;并行跑的两个测试文件还会写到同一个 settings.json。
//
// 契约:
//   - electronMock({ prefix, extra }):返回可直接交给 vi.mock('electron') 工厂的模块对象;
//   - getPath('userData') 是一个已经建好的目录,其余路径都在它下面;
//   - extra 原样合进来(测试自己还要 ipcMain / dialog 之类时用)。
//
// 注意:本助手(连同它依赖的 temp-dir)必须在「收集阶段」被加载 —— 清理目录的 afterAll 是在
// 模块加载时登记的。测试文件顶部的静态 import 了会用到 electron 的源码模块时,工厂在 import
// 阶段就被触发,自然满足;若文件里只在某个用例内部才第一次 import electron,就在文件顶部
// 再写一行 `import { electronMock } from '<rel>/helpers/electron-mock'`,否则钩子登记得太晚,
// 目录不会被删(用 `npm run test:leaks -- --all <文件名片段>` 可以量出来)。
// =============================================================

import { join } from 'node:path'
import { tempDir } from './temp-dir'

export interface ElectronMockOptions {
  /** userData 目录名的前缀,默认 ea-userdata- */
  prefix?: string
  /** 合并进 mock 模块的其它成员(ipcMain、dialog …),会覆盖同名成员 */
  extra?: Record<string, unknown>
}

/** 返回可以直接交给 vi.mock('electron') 工厂的模块对象。每次调用各建一个 userData。 */
export function electronMock({ prefix = 'ea-userdata-', extra = {} }: ElectronMockOptions = {}): Record<string, unknown> {
  const userData = tempDir(prefix, { scope: 'file' })
  const getPath = (name: string): string => (name === 'userData' ? userData : join(userData, String(name)))
  return { ...extra, app: { getPath, isPackaged: false } }
}
