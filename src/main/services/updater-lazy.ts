// =============================================================
// electron-updater 用到才加载(batch243)
// 它一家带起十几个包(builder-util-runtime / fs-extra / js-yaml / semver …),只有「下载并安装」走得到;
// 启动时的检查更新走 GitHub API(update-service.ts),与它无关。本模块在启动闭包里,所以不能在模块顶层加载。
// 2026-11-29 实测:改之前主进程启动时加载的 27 个 npm 包里有 15 个是它和它的依赖,改之后剩 12 个。
// 加载一次后复用;加载失败不缓存,下次调用再试。
// =============================================================

import type { autoUpdater as AutoUpdater } from 'electron-updater'

export type Updater = typeof AutoUpdater

let updaterPromise: Promise<Updater> | null = null

/**
 * 走 default 不走具名导出:electron-updater 是 CJS 包,autoUpdater 那个导出是个按平台惰性构造的 getter,
 * 原生 import() 的具名导出靠静态分析认,认不出它 —— 2026-11-29 在真实 Electron 45 里实测
 * (await import('electron-updater')).autoUpdater 是 undefined,.default.autoUpdater 才是那个对象。
 * 用例里 mock 这个包时要照真实形状给:{ default: { autoUpdater } };真实运行时的核对在
 * tests/main/lazy-import-interop.test.ts。
 * 用 import() 而不是 createRequire:单测里的 vi.mock 拦得住它。
 */
export function loadAutoUpdater(): Promise<Updater> {
  updaterPromise ??= import('electron-updater')
    .then((mod) => mod.default.autoUpdater)
    .catch((err: unknown) => {
      updaterPromise = null
      throw err
    })
  return updaterPromise
}
