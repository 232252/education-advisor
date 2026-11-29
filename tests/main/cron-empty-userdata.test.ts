// =============================================================
// batch 228 — cron-service 不接受「userData 为空」(与 batch227 的 settings-service 同一口径)
//
// 缺陷形态:cron-service 的三个文件路径在 constructor 里按 app.getPath('userData') 拼出来。
// 为空时拼出的是裸文件名 —— 写盘落到进程的当前目录(开发机上就是仓库根:任务文件里带着
// 教师写的提示词)。生产环境走不到;测试里把 userData 给成空串的 mock 则会悄悄写出来
// (cron-service-flush-retry 加上收尾的 shutdown 后,batch228 就在仓库根见到过两个)。
// 修法:为空直接报错点名。谁再把「空串继续用」加回来,这一例先红。
// =============================================================

import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

const other = fileTmpDir()
vi.mock('electron', () => ({
  app: {
    // 只有 userData 是空的;别的路径照常给(logger 在 import 阶段就会要),免得它们往 cwd 里建目录
    getPath: (name: string) => (name === 'userData' ? '' : path.join(other, String(name))),
    isPackaged: false,
  },
}))
// cron-service 的依赖链上有真实的 settings-service(它同样拒绝空 userData):mock 掉,只验 cron 自己的
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ feishu: { bitableSync: { enabled: false, syncInterval: '0 */6 * * *' } } }),
  },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn().mockReturnValue('') },
}))
vi.mock('../../src/main/services/feishu-service', () => ({
  syncBitableNow: vi.fn().mockResolvedValue({ success: true }),
}))

it('userData 为空:直接报错点名,不再把任务文件落成相对当前目录的裸文件名', async () => {
  await expect(import('../../src/main/services/cron-service')).rejects.toThrow(
    "[cron] app.getPath('userData') 为空",
  )
})
