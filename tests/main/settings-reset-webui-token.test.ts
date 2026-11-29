// =============================================================
// batch 247 — 「恢复默认设置」× WebUI 访问令牌(源码接线)
//
// 缺陷形态:处理器删掉了 keystore 里的 WebUI 令牌,可 WebUI 服务内存里那份没人清——
// 本次会话里旧令牌一直有效、界面与托盘也还显示它,重启后才换成新令牌(教师的手机那时才被登出)。
// 修法:处理器在通知 WebUI 重新同步之前,先让它忘掉内存里的令牌;下一次 sync 发现两处都没有,生成新令牌并重启网关。
// 这里盯接线与顺序(行为在 tests/main/webui-service.test.ts)。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SOURCE = join(import.meta.dirname, '..', '..', 'src', 'main', 'ipc', 'settings-handlers.ts')

describe('恢复默认设置 × WebUI 访问令牌', () => {
  it('处理器清掉 keystore 里的令牌之后,先让 WebUI 服务忘掉内存里那份,再重新同步', () => {
    const text = readFileSync(SOURCE, 'utf8')
    const at = text.indexOf('IPC_SETTINGS_RESET,')
    expect(at).toBeGreaterThan(0)
    const handler = text.slice(at)
    const end = handler.indexOf('\n  })\n')
    const body = end === -1 ? handler : handler.slice(0, end)
    const cleared = body.indexOf('deleteSecret(WEBUI_ACCESS_TOKEN_KEY)')
    const forgot = body.indexOf('webUiService.forgetAccessToken()')
    const resync = body.indexOf('webUiService.syncFromSettings()')
    expect(cleared).toBeGreaterThan(0)
    expect(forgot).toBeGreaterThan(cleared)
    expect(resync).toBeGreaterThan(forgot)
  })
})
