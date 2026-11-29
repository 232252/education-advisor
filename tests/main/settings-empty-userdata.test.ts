// =============================================================
// batch 227 — settings-service 不再兜底「userData 为空」
//
// 缺陷形态:constructor 里 app.getPath('userData') 为空时落到 <系统临时目录>/ea-settings-fallback-userdata
// —— 一个公共位置的固定名目录。生产环境走不到这个分支;留着它,只会让「mock 在 import 期返回空串」
// 的测试悄悄往公共位置写,并行跑的测试文件还共用同一份 settings.json。
// 取证(batch227):把这个兜底临时改成直接抛错跑一轮全量,7896 例里没有一例是因为它红的
// (唯一一例是 im-web-tools 的起进程时限,单跑 3 次都过) —— 兜底已经没有任何测试依赖,可以收紧。
//
// 断言只看「import 被拒、报错点名 userData」:谁再把兜底加回来(落到别的目录继续用),
// import 就会成功,这一例先红。不去数公共临时目录里有没有多出东西 —— 那是 temp-dir 助手与
// 残留预算的活,测试文件自己不引用系统临时目录(见 test-temp-dir-hygiene)。
// =============================================================

import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

const other = fileTmpDir()
vi.mock('electron', () => ({
  app: {
    // 只有 userData 是空的;别的路径照常给(utils/log 在 import 阶段就会要),免得它们往 cwd 里建目录
    getPath: (name: string) => (name === 'userData' ? '' : path.join(other, String(name))),
    isPackaged: false,
  },
}))

it('userData 为空:直接报错点名,不再兜底到别处落盘', async () => {
  await expect(import('../../src/main/services/settings-service')).rejects.toThrow(
    "[settings] app.getPath('userData') 为空",
  )
})
